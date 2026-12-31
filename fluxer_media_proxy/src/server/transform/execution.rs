// SPDX-License-Identifier: AGPL-3.0-or-later

use crate::{
    coalescer::CoalescerError,
    image_quality::ImageQuality,
    image_transform::ImageOptions,
    media_process::{self, MediaError, ProcessedMedia},
    metrics,
    output_format::OutputFormat,
    request_log::{self, Stage},
    server::transform::TransformRuntime,
    timed_semaphore::TimedSemaphoreError,
};
use bytes::Bytes;
use std::time::{Duration, Instant};

// Fork imports.
use crate::{
    image_quality::ResolvedImageQuality,
    media_process::{AvWork, VideoThumbnailOptions},
};

struct TimedMedia {
    media: ProcessedMedia,
    elapsed_ms: u64,
}

pub(in crate::server) struct VideoTransformOptions {
    pub(in crate::server) format: OutputFormat,
    pub(in crate::server) width: Option<u32>,
    pub(in crate::server) height: Option<u32>,
    pub(in crate::server) quality: ImageQuality,
    pub(in crate::server) deadline_ms: Option<i64>,
}

pub(in crate::server) async fn run_transform(
    runtime: &TransformRuntime,
    data: Bytes,
    options: ImageOptions,
) -> anyhow::Result<ProcessedMedia> {
    let deadline = deadline_instant(options.deadline_ms);
    let media_limits = runtime.limits();
    let transform_metrics = runtime.metrics();
    let cost_data = data.clone();
    let timed = runtime
        .tasks()
        .run_native(
            deadline,
            move || {
                Ok(media_process::image_transform_cost(
                    &cost_data,
                    &options,
                    &media_limits,
                )?)
            },
            move || {
                let started = Instant::now();
                let media = media_process::transform_image(
                    &data,
                    &options,
                    &media_limits,
                    &transform_metrics,
                )?;
                Ok(TimedMedia {
                    media,
                    elapsed_ms: metrics::duration_millis(started.elapsed()),
                })
            },
        )
        .await?;
    runtime.metrics().observe_image_duration(timed.elapsed_ms);
    request_log::record_stage(Stage::Transform, timed.elapsed_ms);
    Ok(timed.media)
}

pub(in crate::server) async fn run_video_transform(
    runtime: &TransformRuntime,
    data: Bytes,
    options: VideoTransformOptions,
) -> anyhow::Result<ProcessedMedia> {
    let VideoTransformOptions {
        format,
        width,
        height,
        quality,
        deadline_ms,
    } = options;
    let deadline = deadline_instant(deadline_ms);
    let media_limits = runtime.limits();
    // Fork: a job that grows (tyne-chat/tyne#885).
    let cost_data = data.clone();
    let cost = move || media_process::av_job_cost(&cost_data, AvWork::Still(quality));
    let timed = runtime
        .tasks()
        .run_native(
            deadline,
            move || Ok(cost()?),
            move || {
                let started = Instant::now();
                // Fork: the frame is scaled as it is converted. Upstream encodes it at full size,
                // decodes that and scales it, which took more memory than the video itself.
                let media = media_process::extract_video_thumbnail_with_options(
                    &data,
                    VideoThumbnailOptions {
                        format,
                        width,
                        height,
                        quality: fork_still_quality(quality, width, height),
                        deadline_ms,
                    },
                    &media_limits,
                )?;
                Ok(TimedMedia {
                    media,
                    elapsed_ms: metrics::duration_millis(started.elapsed()),
                })
            },
        )
        .await?;
    runtime.metrics().observe_video_duration(timed.elapsed_ms);
    request_log::record_stage(Stage::Transform, timed.elapsed_ms);
    Ok(timed.media)
}

pub(in crate::server) fn coalesced_work_result<T>(result: anyhow::Result<T>) -> anyhow::Result<T> {
    let Err(error) = result else {
        return result;
    };
    let retyped = match error.downcast_ref::<TimedSemaphoreError>() {
        // Fork: a full line is a reason to come back soon, not a timeout (tyne-chat/tyne#885).
        Some(TimedSemaphoreError::QueueFull) => CoalescerError::Overloaded,
        Some(TimedSemaphoreError::RequestTimeout) => CoalescerError::RequestTimeout,
        Some(TimedSemaphoreError::Closed) => CoalescerError::Unavailable,
        None => return Err(error),
    };
    Err(anyhow::Error::new(retyped))
}

pub(in crate::server) fn transform_error_is_timeout(error: &anyhow::Error) -> bool {
    let admission = error.downcast_ref::<TimedSemaphoreError>();
    error.downcast_ref::<MediaError>() == Some(&MediaError::RequestTimeout)
        || admission == Some(&TimedSemaphoreError::RequestTimeout)
        || admission == Some(&TimedSemaphoreError::QueueFull)
}

pub(in crate::server) fn deadline_instant(deadline_ms: Option<i64>) -> Option<Instant> {
    let deadline_ms = deadline_ms?;
    let remaining_ms = deadline_ms.saturating_sub(metrics::now_ms()).max(0) as u64;
    Some(Instant::now() + Duration::from_millis(remaining_ms))
}

/// Fork: upstream encodes a still at its full size with this quality, whatever was asked for.
fn fork_still_quality(
    quality: ImageQuality,
    width: Option<u32>,
    height: Option<u32>,
) -> ResolvedImageQuality {
    if width.is_none() && height.is_none() {
        ResolvedImageQuality::High
    } else {
        quality.resolve_static()
    }
}
