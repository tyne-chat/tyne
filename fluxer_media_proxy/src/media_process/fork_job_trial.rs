// SPDX-License-Identifier: AGPL-3.0-or-later

//! Fork: one whole native job, estimated and run as the server does it but with a budget of its
//! own: one for each place that calls `run_native`. The measuring harness (`examples/fork_native_memory.rs`), the test that holds jobs to
//! their reservation (`tests/fork_job_memory.rs`) and the fuzz target all go through this, so that
//! they try what production runs.

use super::{
    AnimatedAvifConversion, AudioExtras, AvWork, JobMemory, JobMemoryRefused, MAX_WAVEFORM_SECONDS,
    MediaError, MediaLimits, MetadataOptions, VideoThumbnailOptions, animated_avif_conversion_cost,
    audio_duration_seconds, audio_extras, av_container, av_job_cost, convert_animated_avif_to_webp,
    extract_video_thumbnail_with_options, fork_strip_cost, fork_strip_image, image_transform_cost,
    metadata::PreparedMetadata, metadata_cost, prepare_metadata, run_within, strip_av_metadata,
    transform_image,
};
use crate::{
    byte_budget::ByteBudget, image_transform::ImageOptions, metrics::transform::TransformMetrics,
    mime,
};
use tempfile::NamedTempFile;

#[derive(Clone, Copy, Debug)]
pub enum TrialJob {
    /// A picture of a video.
    Still(ImageOptions),
    Transform(ImageOptions),
    Metadata,
    /// Of a video, a song or an image, by its content.
    Strip,
    /// The waveform and the cover of a song.
    Extras,
    Duration,
    /// An animated AVIF as WebP, and nothing for any other file.
    AnimatedAvif,
}

pub enum TrialOutput {
    Bytes(Vec<u8>),
    /// A stripped video or song. The proxy never has it in memory either.
    File(NamedTempFile),
    Metadata(PreparedMetadata),
    Extras(AudioExtras),
    Duration(Option<f64>),
}

pub struct Trial {
    /// What the job would reserve before it starts.
    pub estimated: JobMemory,
    /// What it had reserved in the end.
    pub reserved: usize,
    pub output: Result<Result<TrialOutput, MediaError>, JobMemoryRefused>,
}

impl TrialJob {
    /// The error is for a file that is turned away before any job.
    pub fn estimate(
        &self,
        input: &[u8],
        limits: &MediaLimits,
        capacity: usize,
    ) -> Result<JobMemory, MediaError> {
        match self {
            Self::Still(options) => av_job_cost(input, AvWork::Still(options.quality)),
            Self::Transform(options) => image_transform_cost(input, options, limits),
            Self::Metadata => metadata_cost(input, limits),
            Self::Extras | Self::Duration => av_job_cost(input, AvWork::Metadata),
            Self::AnimatedAvif => animated_avif_conversion_cost(input, limits),
            Self::Strip if av_container(mime::sniff(input).mime).is_some() => {
                av_job_cost(input, AvWork::Remux)
            }
            Self::Strip => fork_strip_cost(input, limits),
        }
        .map(|cost| cost.fork_job(capacity))
    }

    /// Runs the job on this thread, with `memory` to begin with and `capacity` at most.
    pub fn run(
        &self,
        input: &[u8],
        limits: &MediaLimits,
        memory: JobMemory,
        capacity: usize,
    ) -> Trial {
        let total = memory.reserved;
        let Some(mut reservation) = ByteBudget::new(capacity).try_reserve(total) else {
            return Trial {
                estimated: memory,
                reserved: 0,
                output: Err(JobMemoryRefused { total }),
            };
        };
        let output = run_within(memory, &mut reservation, || self.work(input, limits));
        Trial {
            estimated: memory,
            reserved: reservation.amount(),
            output,
        }
    }

    fn work(&self, input: &[u8], limits: &MediaLimits) -> Result<TrialOutput, MediaError> {
        match self {
            Self::Still(options) => extract_video_thumbnail_with_options(
                input,
                VideoThumbnailOptions {
                    format: options.format,
                    width: options.width,
                    height: options.height,
                    quality: options.quality.resolve_static(),
                    deadline_ms: None,
                },
                limits,
            )
            .map(|media| TrialOutput::Bytes(media.bytes)),
            Self::Transform(options) => {
                transform_image(input, options, limits, &TransformMetrics::default())
                    .map(|media| TrialOutput::Bytes(media.bytes))
            }
            Self::Metadata => prepare_metadata(
                input,
                &MetadataOptions::default(),
                limits,
                &TransformMetrics::default(),
            )
            .map(TrialOutput::Metadata),
            Self::Strip => match av_container(mime::sniff(input).mime) {
                Some(container) => {
                    let output = NamedTempFile::new().map_err(|_| MediaError::MediaEncodeFailed)?;
                    strip_av_metadata(input, container, output.path(), limits, None)
                        .map(|()| TrialOutput::File(output))
                }
                None => fork_strip_image(input, limits, None)
                    .map(|stripped| TrialOutput::Bytes(stripped.bytes)),
            },
            Self::Extras => {
                audio_extras(input, limits, None, MAX_WAVEFORM_SECONDS).map(TrialOutput::Extras)
            }
            Self::Duration => audio_duration_seconds(input, None).map(TrialOutput::Duration),
            Self::AnimatedAvif => {
                convert_animated_avif_to_webp(input, limits, None).map(|conversion| {
                    TrialOutput::Bytes(match conversion {
                        AnimatedAvifConversion::Converted(converted) => converted.bytes,
                        AnimatedAvifConversion::NotAnimatedAvif => Vec::new(),
                    })
                })
            }
        }
    }
}
