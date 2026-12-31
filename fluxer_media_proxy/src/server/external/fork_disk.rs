// SPDX-License-Identifier: AGPL-3.0-or-later

//! Fork: somebody else's file that goes to disk while it is fetched, for `buffer_external_response`
//! (tyne-chat/tyne#885). Many servers do not say how long a file is, so it can turn out large on
//! the way. The limits are upstream's.

use super::ExternalFetchError;
use crate::{
    byte_budget::BudgetedBytes,
    fork_disk_input::{DiskInput, DiskInputs},
    metrics::external::ExternalMetrics,
    public_net_policy::external_url_for_log,
    response_body_limit,
};
use bytes::Bytes;
use std::io;
use tracing::warn;

pub(super) struct ExternalToDisk<'a> {
    pub(super) url: &'a str,
    pub(super) metrics: &'a ExternalMetrics,
    pub(super) declared_length: Option<usize>,
    pub(super) limit: usize,
}

impl ExternalToDisk<'_> {
    /// The whole file, of which `start` has been read already.
    pub(super) async fn read(
        self,
        disk: Option<&DiskInputs>,
        start: [Bytes; 2],
        mut response: reqwest::Response,
    ) -> Result<BudgetedBytes, ExternalFetchError> {
        let Some(disk) = disk else {
            return Err(self.no_room());
        };
        let known = self.declared_length.unwrap_or(0);
        let mut input = DiskInput::new(disk, known)
            .await
            .map_err(|error| self.disk_failed(&error))?;
        let mut length = 0;
        for chunk in start {
            length = self.append(&mut input, length, chunk).await?;
        }
        let mut empty_chunks = response_body_limit::response_body_chunk_limit(self.limit as u64);
        while let Some(chunk) = response.chunk().await.map_err(|error| {
            let error = error.without_url();
            self.failed(&format!("external body read failed: {error}"))
        })? {
            if chunk.is_empty() {
                empty_chunks = empty_chunks
                    .checked_sub(1)
                    .ok_or(ExternalFetchError::PayloadTooLarge)?;
                continue;
            }
            length = self.append(&mut input, length, chunk).await?;
        }
        if self
            .declared_length
            .is_some_and(|declared| declared != length)
        {
            return Err(self.failed("external body length did not match Content-Length"));
        }
        input
            .finish(length)
            .await
            .map_err(|error| self.disk_failed(&error))
    }

    async fn append(
        &self,
        input: &mut DiskInput,
        length: usize,
        chunk: Bytes,
    ) -> Result<usize, ExternalFetchError> {
        let end = length + chunk.len();
        if end > self.limit {
            warn!(url = %external_url_for_log(self.url), "external payload too large");
            return Err(ExternalFetchError::PayloadTooLarge);
        }
        input
            .grow_to(end)
            .map_err(|error| self.disk_failed(&error))?;
        input
            .write(length, chunk)
            .await
            .map_err(|error| self.disk_failed(&error))?;
        Ok(end)
    }

    fn failed(&self, reason: &str) -> ExternalFetchError {
        warn!(url = %external_url_for_log(self.url), reason, "external fetch failed");
        self.metrics.fetch_failures.inc();
        ExternalFetchError::FetchFailed
    }

    fn no_room(&self) -> ExternalFetchError {
        self.metrics.external_buffer_rejected.inc();
        ExternalFetchError::BufferBudgetExhausted
    }

    /// Like no room in memory: it can be tried again.
    fn disk_failed(&self, error: &io::Error) -> ExternalFetchError {
        warn!(%error, "an external file could not be kept on disk");
        self.no_room()
    }
}
