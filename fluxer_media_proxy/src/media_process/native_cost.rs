// SPDX-License-Identifier: AGPL-3.0-or-later

use super::image_probe::probe_image_dims;
use super::loaded_image::{static_output_pixels, validate_dimensions_u32};
use super::native_runtime::ensure_vips_init;
use super::transform::heif_source_may_be_a_sequence;
use super::{ImageDimensions, MediaError};
use crate::{constants, image_transform::ImageOptions, media_limits::MediaLimits, mime};

// Fork imports.
use super::fork_image_memory::{self, DecodeFor};
use super::fork_job_memory::{AvWork, JobMemory, av_job_cost};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum NativeCost {
    Bytes(usize),
    UpToBudget(usize),
    // Fork: a job whose decoders may ask for more (fork_job_memory.rs).
    Job(JobMemory),
}
const ANIMATED_CANVAS_BUFFERS: usize = 8;
const RGBA_BYTES_PER_PIXEL: usize = 4;
const HEIF_SEQUENCE_BUDGET_SHARE: usize = 2;

pub fn image_transform_cost(
    input: &[u8],
    options: &ImageOptions,
    media_limits: &MediaLimits,
) -> Result<NativeCost, MediaError> {
    ensure_vips_init()?;
    let sniffed = mime::sniff(input);
    let sniffed_mime = sniffed.mime;
    let dims = cost_image_dims(media_limits, input, sniffed_mime)?;
    let source_pixels = dims.width as usize * dims.height as usize;
    let options = fit_static_output_to_budget(input, sniffed_mime, options, dims, media_limits);
    // Fork: an SVG can come out larger than it is.
    let output_pixels = fork_image_memory::output_pixels(sniffed_mime, &options, dims);
    // Fork: measured by format (fork_image_memory.rs, tyne-chat/tyne#885).
    let encode = fork_image_memory::output_bytes_per_pixel(sniffed_mime, &options, dims);
    let pixel_cost = if options.is_animated() && dims.pages > 1 {
        source_pixels.max(output_pixels) * RGBA_BYTES_PER_PIXEL * ANIMATED_CANVAS_BUFFERS
            + output_pixels * encode
            + fork_image_memory::kept_animation_bytes(input, sniffed_mime, &options, dims)
    } else {
        fork_image_memory::decode_bytes(input, sniffed_mime, dims, DecodeFor::transform(&options))
            + output_pixels * encode
    };
    let cost = (input.len() + fork_image_memory::IMAGE_FIXED_BYTES).saturating_add(pixel_cost);
    if !options.is_animated() {
        return Ok(NativeCost::Bytes(cost));
    }
    let Some(accumulated_pixels) = accumulated_decode_pixels(sniffed, media_limits) else {
        return Ok(NativeCost::Bytes(cost));
    };
    // Fork: a sequence says how many frames it has.
    let cost = cost.saturating_add(fork_image_memory::sequence_bytes(
        input,
        dims,
        accumulated_pixels,
    ));
    if sniffed_mime == "image/apng" {
        Ok(NativeCost::Bytes(cost))
    } else {
        Ok(NativeCost::UpToBudget(cost))
    }
}

pub(super) fn accumulated_decode_pixels(
    sniffed: mime::SniffInfo,
    media_limits: &MediaLimits,
) -> Option<usize> {
    let pixels = if sniffed.mime == "image/apng" {
        let frames = sniffed.frames.min(media_limits.animated_frames()).max(1);
        (sniffed.width as usize)
            .saturating_mul(sniffed.height as usize)
            .saturating_mul(frames as usize)
    } else if heif_source_may_be_a_sequence(sniffed) {
        media_limits.native_memory_budget_bytes()
            / HEIF_SEQUENCE_BUDGET_SHARE
            / RGBA_BYTES_PER_PIXEL
    } else {
        return None;
    };
    Some(pixels.min(media_limits.animated_total_pixels()))
}

fn cost_image_dims(
    media_limits: &MediaLimits,
    input: &[u8],
    sniffed_mime: &str,
) -> Result<ImageDimensions, MediaError> {
    if sniffed_mime == "image/bmp"
        && let Some((width, height)) = bmp_header_dims(input)
    {
        validate_dimensions_u32(media_limits, width, height)?;
        return Ok(ImageDimensions {
            width,
            height,
            pages: 1,
            bands: 4,
            eight_bit: true,
        });
    }
    probe_image_dims(media_limits, input)
}

fn bmp_header_dims(input: &[u8]) -> Option<(u32, u32)> {
    let read = |offset: usize, len: usize| input.get(offset..offset + len);
    let header_size = u32::from_le_bytes(read(14, 4)?.try_into().ok()?);
    if header_size == 12 {
        let width = u16::from_le_bytes(read(18, 2)?.try_into().ok()?);
        let height = u16::from_le_bytes(read(20, 2)?.try_into().ok()?);
        return Some((u32::from(width), u32::from(height)));
    }
    if header_size < 16 {
        return None;
    }
    let width = i32::from_le_bytes(read(18, 4)?.try_into().ok()?);
    let height = i32::from_le_bytes(read(22, 4)?.try_into().ok()?);
    Some((u32::try_from(width).ok()?, height.unsigned_abs()))
}

pub(super) fn fit_static_output_to_budget(
    input: &[u8],
    sniffed_mime: &str,
    options: &ImageOptions,
    dims: ImageDimensions,
    media_limits: &MediaLimits,
) -> ImageOptions {
    let mut fitted = *options;
    if options.is_animated() {
        return fitted;
    }
    // Fork: measured by format, as in `image_transform_cost`.
    let affordable_pixels = media_limits
        .native_memory_budget_bytes()
        .saturating_sub(input.len() + fork_image_memory::IMAGE_FIXED_BYTES)
        .saturating_sub(fork_image_memory::decode_bytes(
            input,
            sniffed_mime,
            dims,
            DecodeFor::transform(options),
        ))
        / fork_image_memory::output_bytes_per_pixel(sniffed_mime, options, dims);
    let max_pixels = affordable_pixels.min(constants::MAX_STATIC_OUTPUT_PIXELS);
    if max_pixels == 0 || static_output_pixels(options, dims) <= max_pixels {
        return fitted;
    }
    let (width, height) = match (options.wants_cover_crop(), options.width, options.height) {
        (true, Some(width), Some(height)) => (width, height),
        _ => (dims.width, dims.height),
    };
    let (width, height) = (f64::from(width), f64::from(height));
    let shrink = (max_pixels as f64 / (width * height)).sqrt();
    fitted.width = Some(((width * shrink).floor() as u32).max(1));
    fitted.height = Some(((height * shrink).floor() as u32).max(1));
    fitted
}

pub fn metadata_cost(input: &[u8], media_limits: &MediaLimits) -> Result<NativeCost, MediaError> {
    let sniffed_mime = mime::sniff(input).mime;
    match mime::category(sniffed_mime) {
        Some(mime::Category::Image) => {
            ensure_vips_init()?;
            let dims = cost_image_dims(media_limits, input, sniffed_mime)?;
            // Fork: measured by format, as in `image_transform_cost`.
            Ok(NativeCost::Bytes(
                (input.len() + fork_image_memory::IMAGE_FIXED_BYTES).saturating_add(
                    fork_image_memory::decode_bytes(
                        input,
                        sniffed_mime,
                        dims,
                        DecodeFor::metadata(),
                    ),
                ),
            ))
        }
        // Fork: a job that grows (fork_job_memory.rs).
        Some(mime::Category::Video | mime::Category::Audio) => {
            av_job_cost(input, input.len(), AvWork::Metadata)
        }
        _ => Ok(NativeCost::Bytes(input.len())),
    }
}

/// Fork: what stripping an image needs (fork_image_memory.rs).
pub fn fork_strip_cost(input: &[u8], media_limits: &MediaLimits) -> Result<NativeCost, MediaError> {
    ensure_vips_init()?;
    fork_strip_bytes(input, media_limits).map(NativeCost::Bytes)
}

/// Fork: the same in one sum, for the cover of a song that is being stripped.
pub(super) fn fork_strip_bytes(
    input: &[u8],
    media_limits: &MediaLimits,
) -> Result<usize, MediaError> {
    let sniffed_mime = mime::sniff(input).mime;
    let dims = cost_image_dims(media_limits, input, sniffed_mime)?;
    Ok((input.len() + fork_image_memory::IMAGE_FIXED_BYTES)
        .saturating_add(fork_image_memory::strip_bytes(input, sniffed_mime, dims)))
}
