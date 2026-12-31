// SPDX-License-Identifier: AGPL-3.0-or-later

//! Fork: memory for the files that requests work on (tyne-chat/tyne#885), and what a request of the
//! API's goes through: it counts as an upload's, and one that has a file in it, as an avatar does,
//! waits until there is memory for that before it is read.

use super::{
    fork_origin::Origin, response::error::text_with_reason,
    routes::fork_animated_avif::internal_auth_matches, state::AppState,
};
use crate::{
    byte_budget::ByteBudget,
    media_process::{MediaBytes, MediaError},
};
use axum::{
    extract::{Request, State},
    http::{HeaderMap, Method, StatusCode, header},
    middleware::Next,
    response::Response,
};
use bytes::Bytes;
use std::{sync::Arc, time::Duration};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};
use tracing::warn;

/// The API gives up after 30 seconds, and the file is still to be worked on then.
const MOST_WAITING: Duration = Duration::from_secs(10);
/// A shorter request has no file in it.
const SMALL_REQUEST_BYTES: usize = 64 * 1024;
const PERMIT_BYTES: usize = 1024;

pub(in crate::server) struct ForkInputs {
    pub(super) public: ByteBudget,
    /// The same memory, with more of the disk behind it.
    pub(super) uploads: ByteBudget,
    pub(super) inline: InlineRoom,
}

/// Memory for files as text in JSON.
pub(in crate::server) struct InlineRoom {
    permits: Arc<Semaphore>,
    all: u32,
    most_waiting: Duration,
}

impl ForkInputs {
    pub(in crate::server) fn public(&self) -> &ByteBudget {
        &self.public
    }

    /// For the request this task answers.
    pub(in crate::server) fn budget(&self) -> &ByteBudget {
        match Origin::current() {
            Origin::Upload => &self.uploads,
            Origin::Public => &self.public,
        }
    }

    pub(in crate::server) fn inline(&self) -> &InlineRoom {
        &self.inline
    }
}

/// A file that a job has made, held until it is sent: in memory, or on disk if it is large. For the
/// job's own thread.
pub(in crate::server) fn hold_output(
    budget: &ByteBudget,
    output: Vec<u8>,
) -> Result<Bytes, MediaError> {
    MediaBytes::from(output)
        .try_into_budgeted(budget)
        .map(Bytes::from_owner)
        .ok_or(MediaError::AllocationFailed)
}

impl InlineRoom {
    pub(super) fn new(bytes: usize) -> Self {
        let all = u32::try_from(bytes / PERMIT_BYTES).unwrap_or(u32::MAX);
        Self {
            permits: Arc::new(Semaphore::new(all as usize)),
            all,
            most_waiting: MOST_WAITING,
        }
    }

    /// For an answer with a file of `length` bytes in it: as text, and as part of the JSON.
    pub(in crate::server) async fn for_answer(&self, length: usize) -> Option<InlinePermit> {
        self.wait(length.div_ceil(3).saturating_mul(8)).await
    }

    /// For a request of `length` bytes: as it comes in, the text in it, and the file.
    async fn for_request(&self, length: usize) -> Option<InlinePermit> {
        self.wait(length.saturating_mul(3).saturating_sub(length / 4))
            .await
    }

    /// `None` if it takes too long. Whoever waits is served in turn, and one that needs more than
    /// there is gets all of it.
    async fn wait(&self, bytes: usize) -> Option<InlinePermit> {
        let permits = u32::try_from(bytes.div_ceil(PERMIT_BYTES)).unwrap_or(u32::MAX);
        let permits = Arc::clone(&self.permits).acquire_many_owned(permits.min(self.all));
        let permit = tokio::time::timeout(self.most_waiting, permits)
            .await
            .ok()?
            .ok()?;
        Some(InlinePermit { _permit: permit })
    }
}

pub(in crate::server) struct InlinePermit {
    _permit: OwnedSemaphorePermit,
}

pub(in crate::server) fn busy_response() -> Response {
    text_with_reason(
        StatusCode::SERVICE_UNAVAILABLE,
        "Service Unavailable",
        "request_memory_in_use",
    )
}

fn body_length(headers: &HeaderMap) -> usize {
    headers
        .get(header::CONTENT_LENGTH)
        .and_then(|length| length.to_str().ok()?.parse().ok())
        .unwrap_or(usize::MAX)
}

/// Every request passes this. Only the API's own have the key for the paths with an underscore.
pub(in crate::server) async fn internal_requests(
    State(app): State<Arc<AppState>>,
    request: Request,
    next: Next,
) -> Response {
    let internal = request.method() == Method::POST
        && request.uri().path().starts_with("/_")
        && internal_auth_matches(request.headers(), &app.cfg.internal_keys);
    if !internal {
        return next.run(request).await;
    }
    let length = body_length(request.headers());
    let _permit = if length <= SMALL_REQUEST_BYTES {
        None
    } else {
        let permit = app.media.fork_inputs().inline().for_request(length).await;
        if permit.is_none() {
            warn!(length, "a request found no memory for the file in it");
            return busy_response();
        }
        permit
    };
    Origin::Upload.scope(next.run(request)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn room_of_100_kib() -> InlineRoom {
        InlineRoom {
            most_waiting: Duration::from_millis(20),
            ..InlineRoom::new(100 * 1024)
        }
    }

    #[tokio::test]
    async fn files_in_requests_wait_for_each_other() {
        let room = room_of_100_kib();
        let first = room.wait(60 * 1024).await.expect("there is room");
        let _second = room.wait(30 * 1024).await.expect("there is room");
        assert!(room.wait(20 * 1024).await.is_none());
        let (third, ()) = tokio::join!(room.wait(20 * 1024), async { drop(first) });
        assert!(third.is_some(), "it gets what the first gives back");
        drop(third);
        assert!(room.for_request(24 * 1024).await.is_some(), "66 KiB");
        assert!(room.for_answer(24 * 1024).await.is_some(), "64 KiB");
    }

    #[tokio::test]
    async fn a_file_larger_than_all_the_room_gets_all_of_it() {
        let room = room_of_100_kib();
        let all = room.wait(usize::MAX).await.expect("it is alone");
        assert!(room.wait(1).await.is_none());
        drop(all);
        assert!(room.wait(1).await.is_some());
    }

    #[test]
    fn a_request_that_does_not_say_how_long_it_is_may_be_any_length() {
        let mut headers = HeaderMap::new();
        assert_eq!(body_length(&headers), usize::MAX);
        headers.insert(header::CONTENT_LENGTH, "12".parse().expect("a value"));
        assert_eq!(body_length(&headers), 12);
    }
}
