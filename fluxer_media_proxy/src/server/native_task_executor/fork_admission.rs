// SPDX-License-Identifier: AGPL-3.0-or-later

//! Fork: a native job waits until there is memory for it, as long as its request can wait
//! (tyne-chat/tyne#885). Upstream refuses it at once, so that a few large photos in a row came out
//! as broken pictures, and as uploads that were not stripped. `fork_line.rs` decides whose turn it
//! is.
//!
//! What a job needs is read from its file first, a few files at a time, and of those with a lot of
//! metadata one (`media_process/fork_image_metadata.rs`). Then the job waits, holding
//! no memory and no place to run, for that much and keeps to it while it runs
//! (`media_process/fork_job_memory.rs`). If its media turns out to need more and there is no more
//! right now, it stops, gives back what it has and waits for the larger amount.

use super::{
    NativeTaskExecutor,
    fork_line::{JobId, Line, Rules},
};
use crate::{
    media_process::{
        JobMemoryRefused, JobReservation, MediaError, NativeCost, WaitsToLook, look_in_turn,
        run_within,
    },
    metrics,
    server::fork_origin::Origin,
    timed_semaphore::{TimedSemaphoreError, TimedSemaphorePermit},
};
use parking_lot::Mutex;
use std::{
    collections::BTreeMap,
    future::Future,
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::sync::{OwnedSemaphorePermit, Semaphore, oneshot};
use tracing::{debug, warn};

/// After this many times a job asks for all there is, and is over if that is not enough.
const MOST_RAISES: usize = 3;

pub(super) struct ForkAdmission {
    rules: Rules,
    jobs: Mutex<Jobs>,
    /// The turn to look at an image with a lot of metadata.
    long_looks: Arc<Semaphore>,
}

struct Jobs {
    line: Line,
    waiting: BTreeMap<JobId, oneshot::Sender<()>>,
}

/// A job's place in the line, and then its memory and its place to run.
struct Place {
    admission: Arc<ForkAdmission>,
    id: JobId,
}

enum Outcome<T> {
    Done(T),
    Refused(JobMemoryRefused),
}

impl ForkAdmission {
    pub(super) fn new(memory: usize, places: usize, public_waiting: usize) -> Arc<Self> {
        let rules = Rules::new(memory, places, public_waiting);
        Arc::new(Self {
            rules,
            jobs: Mutex::new(Jobs {
                line: Line::new(rules),
                waiting: BTreeMap::new(),
            }),
            long_looks: Arc::new(Semaphore::new(1)),
        })
    }

    pub(super) fn most_waiting(&self) -> usize {
        self.rules.most_waiting()
    }

    async fn enter(
        self: &Arc<Self>,
        origin: Origin,
        bytes: usize,
        deadline: Option<Instant>,
    ) -> Result<Place, TimedSemaphoreError> {
        let (sender, turn) = oneshot::channel();
        let place = {
            let mut jobs = self.jobs.lock();
            let id = jobs
                .line
                .join(origin, bytes)
                .map_err(|_| TimedSemaphoreError::QueueFull)?;
            jobs.waiting.insert(id, sender);
            jobs.start();
            Place {
                admission: Arc::clone(self),
                id,
            }
        };
        until(deadline, turn)
            .await?
            .map_err(|_| TimedSemaphoreError::Closed)?;
        Ok(place)
    }

    async fn long_look(
        &self,
        deadline: Option<Instant>,
    ) -> Result<OwnedSemaphorePermit, TimedSemaphoreError> {
        until(deadline, Arc::clone(&self.long_looks).acquire_owned())
            .await?
            .map_err(|_| TimedSemaphoreError::Closed)
    }
}

async fn until<T>(
    deadline: Option<Instant>,
    turn: impl Future<Output = T>,
) -> Result<T, TimedSemaphoreError> {
    match deadline {
        Some(deadline) => tokio::time::timeout_at(deadline.into(), turn)
            .await
            .map_err(|_| TimedSemaphoreError::RequestTimeout),
        None => Ok(turn.await),
    }
}

impl Jobs {
    fn start(&mut self) {
        for id in self.line.start() {
            if let Some(turn) = self.waiting.remove(&id) {
                // Without a receiver the job has been given up, and its place leaves the line next.
                let _ = turn.send(());
            }
        }
    }
}

impl Drop for Place {
    fn drop(&mut self) {
        let mut jobs = self.admission.jobs.lock();
        jobs.waiting.remove(&self.id);
        jobs.line.leave(self.id);
        jobs.start();
    }
}

impl JobReservation for Place {
    fn amount(&self) -> usize {
        self.admission.jobs.lock().line.reserved(self.id)
    }

    fn try_grow(&mut self, additional: usize) -> bool {
        self.admission.jobs.lock().line.grow(self.id, additional)
    }
}

impl NativeTaskExecutor {
    /// The rest of `run_native`, from the job's turn to have its file looked at.
    pub(super) async fn fork_run<T, C, F>(
        &self,
        deadline: Option<Instant>,
        wait_started: Instant,
        permit: Result<TimedSemaphorePermit, TimedSemaphoreError>,
        cost: C,
        work: F,
    ) -> anyhow::Result<T>
    where
        T: Send + 'static,
        C: Fn() -> anyhow::Result<NativeCost> + Send + 'static,
        F: Fn() -> anyhow::Result<T> + Send + Sync + 'static,
    {
        let mut wait = Wait {
            deadline,
            waited: wait_started.elapsed(),
            started: Instant::now(),
        };
        let result = self
            .fork_run_after_waiting(&mut wait, permit, cost, work)
            .await;
        self.native_metrics
            .observe_wait(metrics::duration_millis(wait.waited));
        result.map_err(|error| {
            if error.downcast_ref() == Some(&TimedSemaphoreError::QueueFull) {
                self.native_metrics.record_rejected();
            }
            if wait.took_most() && error.downcast_ref() == Some(&MediaError::RequestTimeout) {
                TimedSemaphoreError::RequestTimeout.into()
            } else {
                error
            }
        })
    }

    /// What the job needs, read from its file. If it is another's turn for that, the job waits without
    /// the place, which someone with a small picture may want.
    async fn fork_look<C>(
        &self,
        wait: &mut Wait,
        permit: TimedSemaphorePermit,
        cost: C,
    ) -> anyhow::Result<NativeCost>
    where
        C: Fn() -> anyhow::Result<NativeCost> + Send + 'static,
    {
        let looked = self
            .run_task(wait.deadline, {
                let span = tracing::Span::current();
                move || {
                    let _span = span.enter();
                    let _permit = permit;
                    match look_in_turn(false, &cost) {
                        Ok(cost) => cost.map(Ok),
                        Err(WaitsToLook) => Ok(Err(cost)),
                    }
                }
            })
            .await?;
        let cost = match looked {
            Ok(cost) => return Ok(cost),
            Err(cost) => cost,
        };
        let waits = Instant::now();
        let turn = self.fork_admission.long_look(wait.deadline).await;
        wait.waited += waits.elapsed();
        wait.started = Instant::now();
        let turn = turn?;
        let span = tracing::Span::current();
        self.run_task(wait.deadline, move || {
            let _span = span.enter();
            let _turn = turn;
            cost()
        })
        .await
    }

    async fn fork_run_after_waiting<T, C, F>(
        &self,
        wait: &mut Wait,
        permit: Result<TimedSemaphorePermit, TimedSemaphoreError>,
        cost: C,
        work: F,
    ) -> anyhow::Result<T>
    where
        T: Send + 'static,
        C: Fn() -> anyhow::Result<NativeCost> + Send + 'static,
        F: Fn() -> anyhow::Result<T> + Send + Sync + 'static,
    {
        let origin = Origin::current();
        let capacity = self.fork_admission.rules.capacity();
        let span = tracing::Span::current();
        let mut job = self
            .fork_look(wait, permit?, cost)
            .await?
            .fork_job(capacity);
        let work = Arc::new(work);
        let mut raises = 0;
        loop {
            if job.reserved > capacity {
                warn!(
                    bytes = job.reserved,
                    capacity, "native work refused, larger than the memory budget"
                );
                return Err(MediaError::TooLargeToProcess.into());
            }
            let joined = Instant::now();
            let place = self
                .fork_admission
                .enter(origin, job.reserved, wait.deadline)
                .await;
            wait.waited += joined.elapsed();
            wait.started = Instant::now();
            let mut place = place.inspect_err(|error| {
                let jobs = self.fork_admission.jobs.lock();
                warn!(
                    %error,
                    ?origin,
                    bytes = job.reserved,
                    waited_ms = metrics::duration_millis(wait.waited),
                    in_use = jobs.line.used(),
                    running = jobs.line.running(),
                    waiting = jobs.line.waiting(),
                    "native work gave up waiting for memory"
                );
            })?;
            let outcome = self
                .run_task(wait.deadline, {
                    let span = span.clone();
                    let work = Arc::clone(&work);
                    move || {
                        let _span = span.enter();
                        match run_within(job, &mut place, || work()) {
                            Ok(result) => result.map(Outcome::Done),
                            Err(refused) => Ok(Outcome::Refused(refused)),
                        }
                    }
                })
                .await?;
            let refused = match outcome {
                Outcome::Done(output) => return Ok(output),
                Outcome::Refused(refused) => refused,
            };
            raises += 1;
            job = if raises < MOST_RAISES || refused.total > capacity {
                job.again(refused, capacity)
            } else {
                job.raised_to(capacity)
            };
            debug!(
                bytes = job.reserved,
                raises, "native work stopped to wait for more memory"
            );
        }
    }
}

/// How long a job has waited, and since when it has run.
struct Wait {
    deadline: Option<Instant>,
    waited: Duration,
    started: Instant,
}

impl Wait {
    /// Whether a job that was too late for its deadline would have made it without the wait.
    fn took_most(&self) -> bool {
        self.deadline
            .is_some_and(|deadline| deadline.saturating_duration_since(self.started) < self.waited)
    }
}

#[cfg(test)]
mod orders;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        media_process::{JobMemory, ask_to_look, claim_more},
        server::native_task_executor::NativeTaskExecutorSettings,
    };
    use futures_util::future::join_all;
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        mpsc,
    };
    use tokio::task::JoinHandle;

    /// A job can have 112 of it, small ones have up to 16.
    const MEMORY: usize = 128;

    fn executor(places: usize, public_waiting: usize) -> Arc<NativeTaskExecutor> {
        let metrics = metrics::Metrics::new();
        Arc::new(NativeTaskExecutor::new(NativeTaskExecutorSettings {
            max_native_transforms: places,
            worker_queue_capacity: public_waiting,
            memory_budget_bytes: MEMORY,
            native_metrics: metrics.native_transform(),
            transform_metrics: metrics.transform(),
        }))
    }

    async fn run<T: Send + 'static>(
        executor: &NativeTaskExecutor,
        deadline: Option<Instant>,
        bytes: usize,
        work: impl Fn() -> T + Send + Sync + 'static,
    ) -> anyhow::Result<T> {
        executor
            .run_native(
                deadline,
                move || Ok(NativeCost::Bytes(bytes)),
                move || Ok(work()),
            )
            .await
    }

    /// A job that has started and runs until it is told to end.
    struct Held {
        end: mpsc::Sender<()>,
        job: JoinHandle<anyhow::Result<()>>,
    }

    impl Held {
        async fn start(executor: &Arc<NativeTaskExecutor>, bytes: usize) -> Self {
            let (end, told) = mpsc::channel();
            let (started, has_started) = oneshot::channel();
            let told = Mutex::new((told, Some(started)));
            let executor = Arc::clone(executor);
            let job = tokio::spawn(async move {
                run(&executor, None, bytes, move || {
                    let mut told = told.lock();
                    let _ = told.1.take().expect("it runs once").send(());
                    let _ = told.0.recv();
                })
                .await
            });
            has_started.await.expect("the job starts");
            Self { end, job }
        }

        async fn end(self) {
            drop(self.end);
            self.job.await.expect("it does not panic").expect("it ends");
        }
    }

    fn in_use(executor: &NativeTaskExecutor) -> (usize, usize, usize) {
        let jobs = executor.fork_admission.jobs.lock();
        assert_eq!(jobs.waiting.len(), jobs.line.waiting());
        (jobs.line.used(), jobs.line.running(), jobs.line.waiting())
    }

    async fn wait_until(condition: impl Fn() -> bool) {
        while !condition() {
            tokio::task::yield_now().await;
        }
    }

    fn is<E>(result: anyhow::Result<impl Sized>, expected: E) -> bool
    where
        E: std::error::Error + PartialEq + Send + Sync + 'static,
    {
        result.is_err_and(|error| error.downcast_ref() == Some(&expected))
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_burst_waits_instead_of_failing() {
        let executor = executor(8, 64);
        let used = Arc::new(AtomicUsize::new(0));
        let most = Arc::new(AtomicUsize::new(0));
        let jobs = (0..200).map(|index| {
            let bytes = [10, 30, 100, 5][index % 4];
            let (used, most) = (Arc::clone(&used), Arc::clone(&most));
            let executor = &executor;
            async move {
                run(executor, None, bytes, move || {
                    let now = used.fetch_add(bytes, Ordering::SeqCst) + bytes;
                    most.fetch_max(now, Ordering::SeqCst);
                    std::thread::yield_now();
                    used.fetch_sub(bytes, Ordering::SeqCst);
                })
                .await
            }
        });
        // 50 each of two sizes of ordinary jobs are more than may wait.
        let refused = join_all(jobs)
            .await
            .into_iter()
            .filter(|result| result.is_err())
            .count();
        assert!(refused <= 100 - 64, "{refused} refused");
        assert!(most.load(Ordering::SeqCst) <= MEMORY);
        assert_eq!(in_use(&executor), (0, 0, 0));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_job_waits_as_long_as_its_request() {
        let executor = executor(8, 64);
        let held = Held::start(&executor, 100).await;
        let soon = Instant::now() + Duration::from_millis(20);
        let late = run(&executor, Some(soon), 60, || ()).await;
        assert!(is(late, TimedSemaphoreError::RequestTimeout));
        assert!(Instant::now() >= soon);
        assert_eq!(in_use(&executor), (100, 1, 0), "it left the line");
        // A small job has room next to it.
        run(&executor, None, 8, || ()).await.expect("it runs");
        held.end().await;
        run(&executor, None, 60, || ()).await.expect("it runs");
        assert_eq!(in_use(&executor), (0, 0, 0));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn whoever_gives_up_makes_room() {
        let executor = executor(8, 64);
        let held = Held::start(&executor, 100).await;
        let waits = |bytes| {
            let executor = Arc::clone(&executor);
            tokio::spawn(async move { run(&executor, None, bytes, || ()).await })
        };
        let first = waits(112);
        wait_until(|| in_use(&executor).2 == 1).await;
        let second = waits(12 + 5);
        wait_until(|| in_use(&executor).2 == 2).await;
        first.abort();
        wait_until(|| in_use(&executor).2 == 1).await;
        held.end().await;
        second.await.expect("no panic").expect("it runs");
        assert_eq!(in_use(&executor), (0, 0, 0));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_job_nobody_waits_for_keeps_its_memory_until_it_ends() {
        let executor = executor(8, 64);
        let held = Held::start(&executor, 100).await;
        held.job.abort();
        assert!(held.job.await.is_err_and(|error| error.is_cancelled()));
        assert_eq!(in_use(&executor), (100, 1, 0));
        drop(held.end);
        run(&executor, None, 60, || ()).await.expect("it runs");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn pictures_with_a_lot_of_metadata_are_opened_in_turn_and_hold_up_no_others() {
        let executor = executor(2, 64);
        let length = 5 << 20;
        let image = [
            b"\x89PNG\r\n\x1a\n",
            &u32::to_be_bytes(length)[..],
            b"tEXt",
            &vec![b'x'; length as usize],
        ];
        let image = Arc::new(image.concat());
        let open = Arc::new(AtomicUsize::new(0));
        let (end, told) = mpsc::channel::<()>();
        let told = Arc::new(Mutex::new(told));
        let start = |deadline: Option<Instant>| {
            let (executor, image) = (Arc::clone(&executor), Arc::clone(&image));
            let (open, told) = (Arc::clone(&open), Arc::clone(&told));
            tokio::spawn(async move {
                let cost = move || {
                    ask_to_look(&image)?;
                    assert_eq!(open.fetch_add(1, Ordering::SeqCst), 0, "one at a time");
                    let _ = told.lock().recv();
                    open.fetch_sub(1, Ordering::SeqCst);
                    Ok(NativeCost::Bytes(1))
                };
                executor.run_native(deadline, cost, || Ok(())).await
            })
        };
        let looks: Vec<_> = (0..4).map(|_| start(None)).collect();
        wait_until(|| open.load(Ordering::SeqCst) == 1).await;
        let soon = Instant::now() + Duration::from_millis(50);
        let late = start(Some(soon)).await.expect("no panic");
        assert!(is(late, TimedSemaphoreError::RequestTimeout));
        for _ in 0..8 {
            run(&executor, None, 1, || ()).await.expect("it runs");
        }
        assert_eq!(open.load(Ordering::SeqCst), 1, "still the first");
        drop(end);
        for look in looks {
            look.await.expect("no panic").expect("it runs");
        }
        assert_eq!(in_use(&executor), (0, 0, 0));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_job_that_panics_gives_its_memory_back() {
        let executor = executor(1, 64);
        let result = run(&executor, None, 100, || panic!("the work panics")).await;
        assert!(result.is_err());
        run(&executor, None, 100, || ()).await.expect("it runs");
        assert_eq!(in_use(&executor), (0, 0, 0));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_job_that_needs_more_starts_again_when_there_is_more() {
        let executor = executor(8, 64);
        let held = Held::start(&executor, 60).await;
        let runs = Arc::new(AtomicUsize::new(0));
        let grows = {
            let (executor, runs) = (Arc::clone(&executor), Arc::clone(&runs));
            tokio::spawn(async move {
                run(&executor, None, 30, move || {
                    runs.fetch_add(1, Ordering::SeqCst);
                    claim_more(40)
                })
                .await
            })
        };
        // It waits for 70 and a quarter, and holds nothing.
        wait_until(|| in_use(&executor) == (60, 1, 1)).await;
        held.end().await;
        grows
            .await
            .expect("no panic")
            .expect("it runs")
            .expect("there is room");
        assert_eq!(runs.load(Ordering::SeqCst), 2);
        assert_eq!(in_use(&executor), (0, 0, 0));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_job_no_memory_is_enough_for_is_refused() {
        let executor = executor(8, 64);
        let result = run(&executor, None, 113, || ()).await;
        assert!(is(result, MediaError::TooLargeToProcess));
        let result = run(&executor, None, 10, || claim_more(103)).await;
        assert!(is(result, MediaError::TooLargeToProcess));
        // One that always wants a little more than it had is done after a few rounds.
        let last = Arc::new(AtomicUsize::new(0));
        let runs = Arc::new(AtomicUsize::new(0));
        let result = {
            let runs = Arc::clone(&runs);
            let held = Held::start(&executor, 20).await;
            let wants_more = {
                let executor = Arc::clone(&executor);
                tokio::spawn(async move {
                    executor
                        .run_native(
                            None,
                            || Ok(NativeCost::Job(JobMemory::estimate(1))),
                            move || {
                                runs.fetch_add(1, Ordering::SeqCst);
                                while claim_more(1).is_ok() {
                                    last.fetch_add(1, Ordering::SeqCst);
                                }
                                Ok(())
                            },
                        )
                        .await
                })
            };
            wait_until(|| in_use(&executor) == (20, 1, 1)).await;
            held.end().await;
            wants_more.await.expect("no panic")
        };
        assert!(is(result, MediaError::TooLargeToProcess));
        assert!(runs.load(Ordering::SeqCst) <= MOST_RAISES + 1);
        assert_eq!(in_use(&executor), (0, 0, 0));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn an_upload_goes_before_what_the_public_waits_for() {
        let executor = executor(8, 2);
        let held = Held::start(&executor, 100).await;
        let order = Arc::new(Mutex::new(Vec::new()));
        let joins = |origin: Origin, name: &'static str| {
            let (executor, order) = (Arc::clone(&executor), Arc::clone(&order));
            tokio::spawn(origin.scope(async move {
                run(&executor, None, 90, move || order.lock().push(name)).await
            }))
        };
        let mut jobs = Vec::new();
        for (index, (origin, name)) in [
            (Origin::Public, "first picture"),
            (Origin::Public, "second picture"),
            (Origin::Upload, "upload"),
        ]
        .into_iter()
        .enumerate()
        {
            jobs.push(joins(origin, name));
            wait_until(|| in_use(&executor).2 == index + 1).await;
        }
        let result = run(&executor, None, 90, || ()).await;
        assert!(is(result, TimedSemaphoreError::QueueFull));
        held.end().await;
        for job in jobs {
            job.await.expect("no panic").expect("it runs");
        }
        assert_eq!(*order.lock(), ["upload", "first picture", "second picture"]);
    }
}
