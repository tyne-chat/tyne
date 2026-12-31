// SPDX-License-Identifier: AGPL-3.0-or-later

//! Fork: several requests for one picture share the work, which the first of them does. When its
//! client goes away, as an app does that is scrolled on, upstream ends the work and with it all the
//! others' requests. Here the next of them does the work. With a wait for memory before it
//! (tyne-chat/tyne#885) there is more time for a client to go away.

use super::{ByteCoalescer, CoalescerError, Slot, SlotClaim};
use std::time::Instant;

impl ByteCoalescer {
    /// The slot to do the work in, or one that has the result of another's work or will have none
    /// in time.
    pub(super) async fn fork_claim(
        &self,
        key: &str,
        deadline: Option<Instant>,
    ) -> Result<SlotClaim, CoalescerError> {
        loop {
            let claim = self.claim(key)?;
            let (slot, coordinator_permit, _) = &claim;
            if coordinator_permit.is_some() || !was_cancelled(slot, deadline).await {
                return Ok(claim);
            }
            // The slot is given back right after it is marked.
            tokio::task::yield_now().await;
        }
    }
}

/// Waits for the result.
async fn was_cancelled(slot: &Slot, deadline: Option<Instant>) -> bool {
    loop {
        let notified = slot.notify.notified();
        tokio::pin!(notified);
        notified.as_mut().enable();
        if let Some(result) = slot.state.lock().as_ref() {
            return matches!(result, Err(CoalescerError::WorkCancelled));
        }
        match deadline {
            Some(deadline) => {
                let wait = tokio::time::timeout_at(deadline.into(), notified);
                if wait.await.is_err() {
                    return false;
                }
            }
            None => notified.await,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        byte_budget::ByteBudget, media_process::MediaBytes, metrics::cache::CoalescerMetrics,
    };
    use std::{
        sync::{
            Arc,
            atomic::{AtomicUsize, Ordering},
        },
        time::Duration,
    };

    fn coalescer() -> Arc<ByteCoalescer> {
        Arc::new(ByteCoalescer::with_budget(
            ByteBudget::new(1024),
            ByteCoalescer::UNBOUNDED_CAPACITY,
            ByteCoalescer::UNBOUNDED_CAPACITY,
            Arc::new(CoalescerMetrics::default()),
        ))
    }

    async fn waits_for(coalescer: &ByteCoalescer) {
        let slot = loop {
            if let Some(slot) = coalescer.keys.lock().in_flight.get("picture").cloned() {
                break slot;
            }
            tokio::task::yield_now().await;
        };
        // The leader, the map and this one.
        while Arc::strong_count(&slot) < 4 {
            tokio::task::yield_now().await;
        }
    }

    #[tokio::test]
    async fn the_next_one_does_the_work_when_the_first_goes_away() {
        let coalescer = coalescer();
        let leader = tokio::spawn({
            let coalescer = Arc::clone(&coalescer);
            async move {
                coalescer
                    .run_once_until("picture", None, std::future::pending, |_| {})
                    .await
            }
        });
        while coalescer.keys.lock().in_flight.is_empty() {
            tokio::task::yield_now().await;
        }
        let runs = Arc::new(AtomicUsize::new(0));
        let waiters: Vec<_> = (0..3)
            .map(|_| {
                let (coalescer, runs) = (Arc::clone(&coalescer), Arc::clone(&runs));
                tokio::spawn(async move {
                    let work = || async move {
                        runs.fetch_add(1, Ordering::SeqCst);
                        // The others join while it works.
                        tokio::task::yield_now().await;
                        Ok(MediaBytes::from(b"done".to_vec()))
                    };
                    coalescer
                        .run_once_until("picture", None, work, |_| {})
                        .await
                })
            })
            .collect();
        waits_for(&coalescer).await;
        leader.abort();
        for waiter in waiters {
            let result = waiter.await.expect("no panic").expect("the work is done");
            assert_eq!(&result[..], b"done");
        }
        assert!(runs.load(Ordering::SeqCst) >= 1);
        assert!(coalescer.keys.lock().in_flight.is_empty());
    }

    #[tokio::test]
    async fn whoever_waits_does_so_until_the_deadline() {
        let coalescer = coalescer();
        let never = coalescer.run_once_until("picture", None, std::future::pending, |_| {});
        let deadline = Instant::now() + Duration::from_millis(20);
        let work = || async { Ok(MediaBytes::from(Vec::new())) };
        let late = coalescer.run_once_until("picture", Some(deadline), work, |_| {});
        tokio::select! {
            biased;
            _ = never => unreachable!("it never ends"),
            result = late => assert_eq!(result.err(), Some(CoalescerError::RequestTimeout)),
        }
    }
}
