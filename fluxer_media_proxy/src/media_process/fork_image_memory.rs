// SPDX-License-Identifier: AGPL-3.0-or-later

//! Fork: what an image job really needs, by format (tyne-chat/tyne#885). The figures are measured
//! peaks of production's libraries with some room above them; `examples/fork_native_memory.rs`
//! measures them again, and `tests/fork_job_memory.rs` holds them to the truth.

use super::{
    ImageDimensions, fork_container_tables::sample_tables, fork_heif_coding, fork_image_metadata,
    image_probe::load_image, loaded_image::static_output_pixels, strip,
};
use crate::{
    image_quality::ImageQuality, image_transform::ImageOptions, output_format::OutputFormat,
};

/// What every image job uses, whatever its size: codec tables, line buffers, the encoder's state.
pub(super) const IMAGE_FIXED_BYTES: usize = 20 << 20;
/// The longest side of what `/_metadata` makes of an image: a placeholder, a classifier's copy.
const METADATA_IMAGE_SIDE: u32 = 512;
/// Rows a decoder that hands out rows holds while a much smaller image is made of them.
const STREAMED_ROWS: usize = 1400;
const STREAMED_ROWS_PER_SHRINK: usize = 20;
/// The process an SVG is drawn in (`FORK_SVG_MEMORY` in fork_svg.c).
const SVG_CHILD_BYTES: usize = 96 << 20;
/// The longest side an SVG is enlarged to (`FLUXER_SVG_RASTER_MAX_SIDE` in vips_image.c).
const SVG_ENLARGED_SIDE: f64 = 2048.0;

#[derive(Clone, Copy, Debug)]
pub(super) enum DecodeFor {
    /// The image as large as it is.
    FullSize,
    /// An image that fits the sides given.
    Within(Option<u32>, Option<u32>),
    /// The middle of the image. It is decoded at its full size, whatever comes of it.
    Cover,
}

impl DecodeFor {
    pub(super) fn metadata() -> Self {
        Self::Within(Some(METADATA_IMAGE_SIDE), Some(METADATA_IMAGE_SIDE))
    }

    pub(super) fn transform(options: &ImageOptions) -> Self {
        match (options.width, options.height) {
            (None, None) => Self::FullSize,
            (Some(_), Some(_)) if options.wants_cover_crop() => Self::Cover,
            (width, height) => Self::Within(width, height),
        }
    }

    /// How many times smaller than the image, which is `width` by `height` as it is seen, the
    /// decoder may make it.
    fn shrink(self, width: u32, height: u32) -> usize {
        let Self::Within(to_width, to_height) = self else {
            return 1;
        };
        let across = to_width.map_or(1, |side| width / side.max(1));
        let down = to_height.map_or(1, |side| height / side.max(1));
        across.max(down).max(1) as usize
    }
}

fn pixels(dims: ImageDimensions) -> usize {
    dims.width as usize * dims.height as usize
}

fn sample_bytes(dims: ImageDimensions, deep: usize) -> usize {
    if dims.eight_bit { 1 } else { deep }
}

fn has_alpha(dims: ImageDimensions) -> bool {
    dims.bands == 2 || dims.bands >= 4
}

/// The decoder's share of a job, without the input.
pub(super) fn decode_bytes(
    input: &[u8],
    sniffed_mime: &str,
    dims: ImageDimensions,
    decode_for: DecodeFor,
) -> usize {
    let source = pixels(dims);
    let decoder = match sniffed_mime {
        "image/jpeg" => jpeg_decode_bytes(input, dims, decode_for),
        "image/png" | "image/apng" => png_decode_bytes(input, dims, decode_for),
        "image/webp" => {
            let whole_frame = if webp_streams(input) { 0 } else { 5 };
            source.saturating_mul(match decode_for {
                DecodeFor::Cover => 10,
                _ if decode_for.shrink(dims.width, dims.height) == 1 => whole_frame + 4,
                _ => whole_frame,
            })
        }
        "image/avif" | "image/heic" | "image/heif" => fork_heif_coding::decode_bytes(input, source),
        "image/tiff" => source
            .saturating_mul(dims.bands as usize)
            .saturating_mul(sample_bytes(dims, 4)),
        "image/bmp" => source.saturating_mul(11),
        "image/jxl" => source.saturating_mul(40),
        "image/svg+xml" => SVG_CHILD_BYTES,
        _ => source.saturating_mul(8),
    };
    decoder.saturating_add(fork_image_metadata::kept_bytes(input))
}

/// The pixels a transform encodes. Only an SVG is ever made larger than it is.
pub(super) fn output_pixels(
    sniffed_mime: &str,
    options: &ImageOptions,
    dims: ImageDimensions,
) -> usize {
    if sniffed_mime != "image/svg+xml" {
        return static_output_pixels(options, dims);
    }
    let (width, height) = (f64::from(dims.width), f64::from(dims.height));
    let across = options.width.map(|side| f64::from(side) / width);
    let down = options.height.map(|side| f64::from(side) / height);
    let scale = match (across, down) {
        (Some(across), Some(down)) if options.wants_cover_crop() => across.max(down),
        (Some(across), Some(down)) => across.min(down),
        (across, down) => across.or(down).unwrap_or(1.0),
    };
    let most = (SVG_ENLARGED_SIDE / width.max(height)).max(1.0);
    let scale = scale.min(most);
    ((width * scale).ceil() * (height * scale).ceil()) as usize
}

/// The encoder's share, per pixel of output, and an SVG's drawing, which has the same size.
pub(super) fn output_bytes_per_pixel(
    sniffed_mime: &str,
    options: &ImageOptions,
    dims: ImageDimensions,
) -> usize {
    let drawn = if sniffed_mime == "image/svg+xml" {
        4
    } else {
        0
    };
    drawn + encode_bytes_per_pixel(options, dims)
}

fn encode_bytes_per_pixel(options: &ImageOptions, dims: ImageDimensions) -> usize {
    match (options.format, options.quality) {
        (OutputFormat::WebP, ImageQuality::Lossless) => 50,
        // Small palette animations become lossless ones.
        (OutputFormat::WebP, ImageQuality::Auto) if options.is_animated() => 50,
        (OutputFormat::WebP, _) if has_alpha(dims) => 52,
        (OutputFormat::WebP, _) => 21,
        (OutputFormat::GIF, _) => 20,
        _ => 8,
    }
}

/// What stripping an image needs, without the input. Most formats are copied without the parts
/// that go; a JPEG that has to be turned and a TIFF are decoded and encoded again.
pub(super) fn strip_bytes(input: &[u8], sniffed_mime: &str, dims: ImageDimensions) -> usize {
    let stripper = match sniffed_mime {
        "image/jpeg" if is_turned(input) => {
            let frame = jpeg_frame(input);
            let kept = frame.coefficient_bytes(pixels(dims));
            let decoded = if frame.buffered { kept } else { 0 };
            pixels(dims)
                .saturating_mul(4)
                .saturating_add(kept)
                .saturating_add(decoded)
        }
        "image/tiff" => {
            let decoded = pixels(dims)
                .saturating_mul(dims.pages.max(1) as usize)
                .saturating_mul(dims.bands as usize)
                .saturating_mul(sample_bytes(dims, 4));
            decoded.saturating_add(decoded / 2)
        }
        _ => input.len(),
    };
    stripper.saturating_add(fork_image_metadata::kept_bytes(input))
}

/// What an animation holds that is decoded as a whole. Most are resized frame by frame, but the
/// direct way for a WebP declines one with metadata or a colour profile, or one to be cropped.
pub(super) fn kept_animation_bytes(
    input: &[u8],
    sniffed_mime: &str,
    options: &ImageOptions,
    dims: ImageDimensions,
) -> usize {
    const ICC_EXIF_XMP: u8 = 0x20 | 0x08 | 0x04;
    let streamed = sniffed_mime != "image/webp"
        || (!options.wants_cover_crop()
            && options.format == OutputFormat::WebP
            && input.get(20).is_some_and(|flags| flags & ICC_EXIF_XMP == 0));
    if streamed {
        return 0;
    }
    whole_animation_bytes(pixels(dims).saturating_mul(dims.pages as usize))
}

/// What a sequence decoded as a whole needs: the frames its sample table has, or the one of a
/// photo, if that is less than the limit. The decoder asks for more should the table be wrong
/// (`fork_job_memory.c`).
pub(super) fn sequence_bytes(input: &[u8], dims: ImageDimensions, pixel_limit: usize) -> usize {
    let is_bmff = input.get(4..8) == Some(b"ftyp");
    whole_animation_bytes(match sample_tables(input) {
        Ok(tables) if is_bmff => {
            pixel_limit.min(pixels(dims).saturating_mul(tables.samples.max(1)))
        }
        _ => pixel_limit,
    })
}

/// RGBA, and the twentieth more that was measured.
fn whole_animation_bytes(pixels: usize) -> usize {
    pixels.saturating_mul(4).saturating_add(pixels / 5)
}

fn is_turned(input: &[u8]) -> bool {
    load_image(input, "").is_ok_and(|image| strip::fork_orientation(&image) > 1)
}

struct JpegFrame {
    /// The whole image's coefficients stay in memory until its last scan.
    buffered: bool,
    /// Samples of all components for one pixel, in 1/64ths.
    samples_per_pixel: usize,
}

impl JpegFrame {
    /// Four components at full resolution, all of them kept.
    const WORST: Self = Self {
        buffered: true,
        samples_per_pixel: 4 * 64,
    };

    fn coefficient_bytes(&self, pixels: usize) -> usize {
        // Two bytes per coefficient, and blocks fill up to whole MCUs.
        let bytes = pixels.saturating_mul(2 * self.samples_per_pixel) / 64;
        bytes.saturating_add(bytes / 32)
    }
}

fn jpeg_frame(input: &[u8]) -> JpegFrame {
    parse_jpeg_frame(input).unwrap_or(JpegFrame::WORST)
}

/// The frame header, and whether its first scan has all components. `None` where libjpeg may read
/// the file and this does not.
fn parse_jpeg_frame(input: &[u8]) -> Option<JpegFrame> {
    let mut offset = 2;
    let mut frame: Option<(JpegFrame, u8)> = None;
    loop {
        if *input.get(offset)? != 0xFF {
            return None;
        }
        let marker = *input.get(offset + 1)?;
        match marker {
            0xFF => {
                offset += 1;
                continue;
            }
            0x01 | 0xD0..=0xD7 => {
                offset += 2;
                continue;
            }
            0xD8 | 0xD9 => return None,
            _ => {}
        }
        let length = usize::from(u16::from_be_bytes([
            *input.get(offset + 2)?,
            *input.get(offset + 3)?,
        ]));
        let payload = input.get(offset + 4..offset + 2 + length)?;
        match marker {
            0xC4 | 0xC8 | 0xCC => {}
            0xC0..=0xCF => {
                if frame.is_some() {
                    return None;
                }
                let components = *payload.get(5)?;
                let factors: Vec<(usize, usize)> = payload
                    .get(6..6 + 3 * usize::from(components))?
                    .as_chunks::<3>()
                    .0
                    .iter()
                    .map(|component| {
                        (
                            usize::from(component[1] >> 4),
                            usize::from(component[1] & 15),
                        )
                    })
                    .collect();
                let widest = factors.iter().map(|factor| factor.0).max()?;
                let highest = factors.iter().map(|factor| factor.1).max()?;
                if widest == 0 || highest == 0 {
                    return None;
                }
                let samples = factors
                    .iter()
                    .map(|(across, down)| (across * down * 64).div_ceil(widest * highest))
                    .sum();
                let progressive = matches!(marker, 0xC2 | 0xC6 | 0xCA | 0xCE);
                frame = Some((
                    JpegFrame {
                        buffered: progressive,
                        samples_per_pixel: samples,
                    },
                    components,
                ));
            }
            0xDA => {
                let (mut frame, components) = frame?;
                frame.buffered |= *payload.first()? < components;
                return Some(frame);
            }
            _ => {}
        }
        offset += 2 + length;
    }
}

fn jpeg_decode_bytes(input: &[u8], dims: ImageDimensions, decode_for: DecodeFor) -> usize {
    let frame = jpeg_frame(input);
    let coefficients = if frame.buffered {
        frame.coefficient_bytes(pixels(dims))
    } else {
        0
    };
    let decoded = if is_turned(input) {
        // Which side is which depends on how it is turned: the one that shrinks less decides.
        let shrink = decode_for
            .shrink(dims.width, dims.height)
            .min(decode_for.shrink(dims.height, dims.width));
        // libvips has libjpeg halve the image up to three times, and keeps a factor of two for
        // itself.
        let loaded = match shrink {
            16.. => 8,
            8.. => 4,
            4.. => 2,
            _ => 1,
        };
        pixels(dims).saturating_mul(5) / (loaded * loaded)
    } else if matches!(decode_for, DecodeFor::Cover) {
        streamed_rows_bytes(dims, dims.bands as usize, 1)
    } else {
        pixels(dims) / 16
    };
    coefficients.saturating_add(decoded)
}

/// The rows on their way through a pipeline that makes a smaller image of them.
fn streamed_rows_bytes(dims: ImageDimensions, pixel_bytes: usize, shrink: usize) -> usize {
    let rows = STREAMED_ROWS
        .max(shrink.saturating_mul(STREAMED_ROWS_PER_SHRINK))
        .min(dims.height as usize);
    (dims.width as usize)
        .saturating_mul(pixel_bytes)
        .saturating_mul(rows)
}

fn png_decode_bytes(input: &[u8], dims: ImageDimensions, decode_for: DecodeFor) -> usize {
    let pixel_bytes = dims.bands as usize * sample_bytes(dims, 2);
    let interlaced = input.get(28) != Some(&0);
    if interlaced || is_turned(input) {
        return pixels(dims).saturating_mul(pixel_bytes).saturating_mul(6) / 5;
    }
    let shrink = match decode_for {
        // A quarter of the image may be enough, or all of it.
        DecodeFor::Cover => (dims.width.max(dims.height) / 64).max(1) as usize,
        _ => decode_for.shrink(dims.width, dims.height),
    };
    streamed_rows_bytes(dims, pixel_bytes, shrink)
}

/// A lossy WebP without alpha comes out row by row; the others need a whole frame first.
fn webp_streams(input: &[u8]) -> bool {
    input.get(12..16) == Some(b"VP8 ")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{image_transform::ResizeMode, test_fixtures::synthetic_image};

    fn dims(width: u32, height: u32) -> ImageDimensions {
        ImageDimensions {
            width,
            height,
            pages: 1,
            bands: 4,
            eight_bit: true,
        }
    }

    fn sized(width: Option<u32>, height: Option<u32>, resize_mode: ResizeMode) -> ImageOptions {
        ImageOptions {
            width,
            height,
            resize_mode,
            ..Default::default()
        }
    }

    #[test]
    fn only_an_svg_comes_out_larger_than_it_is() {
        let wide = dims(100, 50);
        let of_svg = |options| output_pixels("image/svg+xml", &options, wide);
        let fit = |width, height| sized(width, height, ResizeMode::Fit);
        assert_eq!(
            output_pixels("image/png", &fit(Some(400), None), wide),
            5000
        );
        assert_eq!(of_svg(fit(None, None)), 5000);
        assert_eq!(of_svg(fit(Some(400), None)), 400 * 200);
        assert_eq!(of_svg(fit(Some(400), Some(100))), 200 * 100);
        assert_eq!(of_svg(fit(Some(10), None)), 10 * 5);
        assert_eq!(of_svg(fit(Some(9000), None)), 2048 * 1024);
        let cover = sized(Some(100), Some(100), ResizeMode::Cover);
        assert_eq!(of_svg(cover), 200 * 100);
        // One larger than the limit for enlarging is drawn as large as it is.
        assert_eq!(
            output_pixels("image/svg+xml", &fit(None, None), dims(4000, 3000)),
            12_000_000
        );
    }

    #[test]
    fn a_progressive_jpeg_keeps_its_coefficients() {
        let baseline = synthetic_image(64, 48, ".jpg[subsample_mode=off]");
        let progressive = synthetic_image(64, 48, ".jpg[subsample_mode=off,interlace]");
        assert!(!jpeg_frame(&baseline).buffered);
        assert_eq!(jpeg_frame(&baseline).samples_per_pixel, 3 * 64);
        assert!(jpeg_frame(&progressive).buffered);
        let halved = synthetic_image(64, 48, ".jpg[subsample_mode=on]");
        assert_eq!(jpeg_frame(&halved).samples_per_pixel, 64 + 16 + 16);
        for length in 0..progressive.len() {
            jpeg_frame(&progressive[..length]);
        }
        assert!(
            jpeg_frame(b"\xFF\xD8\xFF\xD9").buffered,
            "unknown is the worst"
        );
    }

    #[test]
    fn a_photo_is_one_frame_of_a_sequence() {
        let limit = 1 << 30;
        let photo = b"\0\0\0\x10ftypheic\0\0\0\0";
        assert_eq!(
            sequence_bytes(photo, dims(100, 100), limit),
            whole_animation_bytes(10_000)
        );
        assert_eq!(
            sequence_bytes(b"\x89PNG\r\n\x1a\n", dims(100, 100), limit),
            whole_animation_bytes(limit)
        );
    }
}
