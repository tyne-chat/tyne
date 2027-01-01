// SPDX-License-Identifier: AGPL-3.0-or-later

//! Fork: whether a file could not be worked on now, or never can be (tyne-chat/tyne#885). The API
//! tries the first again after a moment, and tells people different things about the two.
//!
//! A file that could not be stripped is not stored. Upstream stores it as it came, with the place
//! and the name that somebody may not know are in it. Only SVG and BMP, which nothing here strips,
//! are still answered as `strip_unsupported_type`, and the API stores those as they are.

use super::MediaFailure;
use crate::{
    media_process::MediaError, mime, storage::StorageError, timed_semaphore::TimedSemaphoreError,
};

/// The work did not get its turn or its memory. Work that began and took too long is not this.
pub(in crate::server) fn is_busy(error: &anyhow::Error) -> bool {
    error.downcast_ref::<TimedSemaphoreError>().is_some()
        || error.downcast_ref() == Some(&MediaError::AllocationFailed)
}

/// Why a file was not stripped, where upstream's answer would be another. Some strippers call a
/// file that they give up on unsupported.
pub(super) fn failure_of_job(error: &anyhow::Error) -> Option<MediaFailure> {
    if is_busy(error) {
        return Some(MediaFailure::Busy);
    }
    (error.downcast_ref() == Some(&MediaError::UnsupportedMediaType)).then(|| {
        MediaFailure::StripFailed {
            detail: format!("{error:?}"),
        }
    })
}

/// Why a file said to be an image is not stripped as one.
pub(super) fn without_stripper(data: &[u8]) -> MediaFailure {
    match mime::sniff(data).mime {
        "image/svg+xml" | "image/bmp" => MediaFailure::StripUnsupportedType,
        other => MediaFailure::StripFailed {
            detail: format!("said to be an image, looks like {other}"),
        },
    }
}

impl MediaFailure {
    /// Whether the file may be stored as it is.
    pub(super) fn has_no_stripper(&self) -> bool {
        matches!(self, Self::StripUnsupportedType)
    }

    /// What a failed read of a stored file is: this failure if the file itself is the reason.
    pub(super) fn or_busy(self, error: &StorageError) -> Self {
        match error {
            StorageError::NotFound
            | StorageError::InvalidKey
            | StorageError::InvalidBucket
            | StorageError::StreamTooLong => self,
            _ => Self::Busy,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::{StatusCode, header};

    #[test]
    fn what_waited_in_vain_can_be_tried_again() {
        for error in [
            TimedSemaphoreError::QueueFull.into(),
            TimedSemaphoreError::RequestTimeout.into(),
            MediaError::AllocationFailed.into(),
        ] {
            assert!(is_busy(&error), "{error}");
        }
        for error in [
            MediaError::RequestTimeout,
            MediaError::TooLargeToProcess,
            MediaError::MediaDecodeFailed,
        ] {
            assert!(!is_busy(&error.into()), "{error}");
        }
    }

    #[test]
    fn only_formats_without_a_stripper_are_stored_as_they_are() {
        let svg = b"<svg xmlns='http://www.w3.org/2000/svg'/>";
        for data in [&svg[..], b"BM\0\0\0\0", b"BMO is a robot"] {
            assert!(without_stripper(data).has_no_stripper());
        }
        for data in [&b"%PDF-1.7"[..], b"", b"\0\0\0\x0Cftypabcd", b"plain"] {
            let failure = without_stripper(data);
            assert_eq!(failure.http_status(), StatusCode::BAD_REQUEST);
            assert!(!failure.has_no_stripper());
        }
        let given_up = failure_of_job(&MediaError::UnsupportedMediaType.into());
        assert_eq!(given_up.expect("it is told apart").code(), "strip_failed");
        assert!(failure_of_job(&MediaError::MediaDecodeFailed.into()).is_none());
        assert!(!MediaFailure::Busy.has_no_stripper());
    }

    #[test]
    fn a_file_that_is_not_there_is_not_busy() {
        let read = |error| MediaFailure::MetadataUploadRead.or_busy(&error);
        assert_eq!(read(StorageError::NotFound).code(), "metadata_upload_read");
        for error in [
            StorageError::BufferBudgetExhausted,
            StorageError::S3("reset".to_owned()),
        ] {
            let response = read(error).into_response();
            assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
            assert_eq!(response.headers()[header::RETRY_AFTER], "2");
        }
    }
}
