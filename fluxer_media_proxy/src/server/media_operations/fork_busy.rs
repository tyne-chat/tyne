// SPDX-License-Identifier: AGPL-3.0-or-later

//! Fork: whether a file could not be worked on now, or never can be (tyne-chat/tyne#885). The API
//! tries the first again after a moment, and tells people different things about the two.

use super::MediaFailure;
use crate::{
    media_process::MediaError, storage::StorageError, timed_semaphore::TimedSemaphoreError,
};

/// The work did not get its turn or its memory. Work that began and took too long is not this.
pub(in crate::server) fn is_busy(error: &anyhow::Error) -> bool {
    error.downcast_ref::<TimedSemaphoreError>().is_some()
        || error.downcast_ref() == Some(&MediaError::AllocationFailed)
}

impl MediaFailure {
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
