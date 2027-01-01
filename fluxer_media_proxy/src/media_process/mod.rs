// SPDX-License-Identifier: AGPL-3.0-or-later

use crate::{
    byte_budget::{BudgetedBytes, ByteBudget},
    constants, metrics,
    native::{NativeStatus, buffer::NativeBuffer},
};

pub use crate::{image_transform::ImageOptions, media_limits::MediaLimits};
mod animated_transform;
mod apng;
mod av_metadata;
mod encoding;
mod image_probe;
mod loaded_image;
mod metadata;
mod native_cost;
pub(crate) mod native_runtime;
mod nsfw_processing;
mod placeholder;
mod streaming_encoder;
mod strip;
mod transform;
mod transform_plan;
mod video_thumbnail;

pub use metadata::{MetadataOptions, finish_metadata, prepare_metadata};
pub use native_cost::{NativeCost, image_transform_cost, metadata_cost};
pub use strip::{
    AvContainer, StrippedImage, audio_duration_seconds, av_container, strip_av_metadata,
    strip_image_metadata, strips_image,
};
pub use transform::transform_image;
pub use video_thumbnail::extract_video_thumbnail;

use bytes::Bytes;
use libc::{c_int, c_longlong};
use std::ops::Deref;
use thiserror::Error;

const PNG_SIGNATURE: &[u8; 8] = b"\x89PNG\r\n\x1a\n";

#[derive(Clone, Debug)]
pub struct ProcessedMedia {
    pub bytes: Vec<u8>,
    pub content_type: &'static str,
}

#[derive(Debug)]
pub struct MediaBytes {
    storage: MediaBytesStorage,
}

#[derive(Debug)]
enum MediaBytesStorage {
    Native(NativeBuffer),
    Rust(Vec<u8>),
}

impl MediaBytes {
    fn from_native(buffer: NativeBuffer) -> Self {
        Self {
            storage: MediaBytesStorage::Native(buffer),
        }
    }

    pub fn resident_bytes(&self) -> usize {
        match &self.storage {
            MediaBytesStorage::Native(buffer) => buffer.resident_bytes(),
            MediaBytesStorage::Rust(buffer) => buffer.capacity(),
        }
    }

    pub fn into_bytes(self) -> Bytes {
        match self.storage {
            MediaBytesStorage::Native(buffer) => Bytes::from_owner(buffer),
            MediaBytesStorage::Rust(buffer) => Bytes::from(buffer),
        }
    }

    pub fn try_into_budgeted(self, budget: &ByteBudget) -> Option<BudgetedBytes> {
        // Fork: a large result, or one there is no memory for right now, goes to disk.
        if budget.fork_belongs_on_disk(self.len()) {
            return budget.fork_store(&self);
        }
        let Some(reservation) = budget.try_reserve(self.resident_bytes()) else {
            return budget.fork_store(&self);
        };
        Some(BudgetedBytes::budgeted(self.into_bytes(), reservation))
    }

    pub fn try_into_vec(self) -> Result<Vec<u8>, MediaError> {
        match self.storage {
            MediaBytesStorage::Native(buffer) => buffer
                .try_to_vec()
                .map_err(|_| MediaError::AllocationFailed),
            MediaBytesStorage::Rust(buffer) => Ok(buffer),
        }
    }
}

impl From<Vec<u8>> for MediaBytes {
    fn from(buffer: Vec<u8>) -> Self {
        Self {
            storage: MediaBytesStorage::Rust(buffer),
        }
    }
}

impl AsRef<[u8]> for MediaBytes {
    fn as_ref(&self) -> &[u8] {
        self
    }
}

impl Deref for MediaBytes {
    type Target = [u8];

    fn deref(&self) -> &Self::Target {
        match &self.storage {
            MediaBytesStorage::Native(buffer) => buffer.as_slice(),
            MediaBytesStorage::Rust(buffer) => buffer.as_slice(),
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ImageDimensions {
    pub width: u32,
    pub height: u32,
    pub pages: u32,
    pub bands: u32,
    pub eight_bit: bool,
}

#[derive(Clone, Copy, Debug, Error, Eq, PartialEq)]
pub enum MediaError {
    #[error("media allocation failed")]
    AllocationFailed,
    #[error("native media init failed")]
    VipsInitFailed,
    #[error("media decode failed")]
    MediaDecodeFailed,
    #[error("media encode failed")]
    MediaEncodeFailed,
    #[error("media transform failed")]
    MediaTransformFailed,
    #[error("invalid image dimensions")]
    InvalidImageDimensions,
    #[error("media too large to process")]
    TooLargeToProcess,
    #[error("unsupported media type")]
    UnsupportedMediaType,
    #[error("stream too long")]
    StreamTooLong,
    #[error("request timed out")]
    RequestTimeout,
    #[error("nsfw scan unavailable")]
    NsfwScanUnavailable,
}

#[derive(Clone, Copy, Debug)]
struct AnimatedProbe {
    width: c_int,
    height: c_int,
    pages: c_int,
}

fn native_optional_deadline(deadline_monotonic_ms: Option<i64>) -> c_longlong {
    match deadline_monotonic_ms {
        Some(deadline) if deadline > 0 => deadline,
        _ => 0,
    }
}

fn ensure_deadline_pending(deadline_monotonic_ms: Option<i64>) -> Result<(), MediaError> {
    match deadline_monotonic_ms {
        Some(deadline) if deadline > 0 && metrics::now_ms() >= deadline => {
            Err(MediaError::RequestTimeout)
        }
        _ => Ok(()),
    }
}

fn native_animated_frame_limit(media_limits: &MediaLimits) -> c_int {
    media_limits.animated_frames().min(c_int::MAX as u32) as c_int
}

fn native_status_error(status: NativeStatus, operation_failure: MediaError) -> Option<MediaError> {
    match status {
        NativeStatus::Ok => None,
        NativeStatus::Unsupported | NativeStatus::CodecFailure => Some(operation_failure),
        NativeStatus::DeadlineExceeded => Some(MediaError::RequestTimeout),
        NativeStatus::WorkLimitExceeded | NativeStatus::OutputLimitExceeded => {
            Some(MediaError::StreamTooLong)
        }
        NativeStatus::InvalidDimensions => Some(MediaError::InvalidImageDimensions),
        NativeStatus::AllocationFailed => Some(MediaError::AllocationFailed),
    }
}

fn native_buffer_to_media_bytes(buffer: NativeBuffer) -> Result<MediaBytes, MediaError> {
    if buffer.len() > constants::MAX_MEDIA_PROXY_BYTES {
        return Err(MediaError::StreamTooLong);
    }
    Ok(MediaBytes::from_native(buffer))
}

// Fork: repairs MP3 frames Chromium cannot decode, on upload and for the backfill
// (tyne-chat/tyne#245).
mod fork_mp3_repair;
pub use fork_mp3_repair::{Mp3RepairReport, fork_repair_stripped_mp3, repair_mp3, repair_mp3_file};

// Fork: animated AVIF uploads become animated WebP before the API reads them
// (tyne-chat/tyne#854).
mod fork_animated_avif;
pub use fork_animated_avif::{
    AnimatedAvifConversion, ConvertedAnimation, animated_avif_conversion_cost,
    convert_animated_avif_to_webp, is_animated_avif,
};

// Fork: an audio upload's cover and waveform for the audio player, and a strip that does not fail
// on a cover the container cannot hold (tyne-chat/tyne#873).
mod fork_audio_extras;
pub use fork_audio_extras::{
    AudioExtras, MAX_WAVEFORM_SECONDS, audio_extras, fork_strip_av_metadata,
};

// Fork: a still at the size asked for, in one step (server/transform/execution.rs).
pub use video_thumbnail::{VideoThumbnailOptions, extract_video_thumbnail_with_options};

// Fork: what a job's memory is, and how a job is held to it (tyne-chat/tyne#885).
mod fork_container_tables;
mod fork_heif_coding;
mod fork_image_memory;
mod fork_image_metadata;
mod fork_job_memory;
mod fork_job_trial;
mod fork_part_count;
#[cfg(test)]
pub(crate) use fork_image_metadata::ask_to_look;
pub use fork_image_metadata::{WaitsToLook, look_in_turn};
#[cfg(test)]
pub(crate) use fork_job_memory::claim_more;
pub use fork_job_memory::{
    AvWork, JobMemory, JobMemoryRefused, JobReservation, av_job_cost, run_within,
};
pub use fork_job_trial::{Trial, TrialJob, TrialOutput};
pub use strip::{fork_strip_cost, fork_strip_image};
