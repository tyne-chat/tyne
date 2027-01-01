// SPDX-License-Identifier: AGPL-3.0-or-later

//! Every order in which requests can come, work can end and requests can go away, with three of
//! them at a time, on the code that production runs (tyne-chat/tyne#1502).
//!
//! `Rules` says what should be the case after each event, in a few lines without a lock or a task.
//! The test goes through every step it can take, and waits after each until the real executor is
//! where the rules are. `formal/tla/Waiting.tla` has the same rules with the moments in between,
//! where a request goes away just after something was given to it.

use super::*;
use crate::{
    media_process::{JobMemory, ask_to_look, claim_more},
    metrics::Metrics,
    server::native_task_executor::{NativeTaskExecutorSettings, fork_line::Shape},
};
use std::{
    collections::{HashMap, VecDeque},
    pin::Pin,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    task::{Context, Poll, Waker},
};

/// A job can have 112 of it, and small ones need up to 16.
const MEMORY: usize = 128;
const MOST_JOBS: usize = 3;

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
struct Kind {
    /// Its file has a lot of metadata.
    long: bool,
    bytes: usize,
    /// What it turns out to need on top.
    more: usize,
}

const KINDS: [Kind; 4] = [
    Kind {
        long: false,
        bytes: 8,
        more: 0,
    },
    Kind {
        long: true,
        bytes: 30,
        more: 0,
    },
    Kind {
        long: false,
        bytes: 30,
        more: 50,
    },
    // More than a job can have.
    Kind {
        long: true,
        bytes: 60,
        more: 60,
    },
];

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
enum At {
    ForPlace,
    Looks,
    ForTurn,
    LooksLong,
    ForMemory,
    Runs,
    /// With all that it needs.
    RunsOn,
    Over,
}

impl At {
    fn works(self) -> bool {
        matches!(
            self,
            Self::Looks | Self::LooksLong | Self::Runs | Self::RunsOn
        )
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Event {
    Ask(Kind),
    /// What the nth job does now is done.
    Goes(usize),
    /// Nobody waits for the nth job any more.
    Leaves(usize),
    /// The deadline passes of the first that still waits for its answer.
    Late(usize),
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Answer {
    Done,
    TooLarge,
    /// It waits no longer, and its work may go on.
    Left,
    Late,
}

#[derive(Clone, Copy, Debug)]
struct Job {
    name: usize,
    kind: Kind,
    at: At,
    there: bool,
    memory: JobMemory,
    id: Option<JobId>,
}

#[derive(Clone, Debug)]
struct Rules {
    places: usize,
    kinds: &'static [Kind],
    jobs: Vec<Job>,
    for_place: VecDeque<usize>,
    for_turn: VecDeque<usize>,
    line: Line,
    names: usize,
}

type Key = (Vec<(Kind, At, bool, usize)>, Vec<usize>, Vec<usize>, Shape);

impl Rules {
    fn new(places: usize, kinds: &'static [Kind]) -> Self {
        Self {
            places,
            kinds,
            jobs: Vec::new(),
            for_place: VecDeque::new(),
            for_turn: VecDeque::new(),
            line: Line::new(super::Rules::new(MEMORY, places, 64)),
            names: 0,
        }
    }

    fn events(&self) -> Vec<Event> {
        let mut events = Vec::new();
        if self.jobs.len() < MOST_JOBS {
            events.extend(self.kinds.iter().copied().map(Event::Ask));
        }
        let goes = self.jobs.iter().enumerate();
        events.extend(
            goes.filter(|(_, job)| job.at.works())
                .map(|(n, _)| Event::Goes(n)),
        );
        let there = (0..self.jobs.len()).filter(|&n| self.jobs[n].there);
        events.extend(there.clone().map(Event::Leaves));
        events.extend(there.take(1).map(Event::Late));
        events
    }

    /// Who has its answer after this, and which.
    fn take(&mut self, event: Event) -> Option<(usize, Answer)> {
        let (n, answer) = match event {
            Event::Ask(kind) => {
                self.for_place.push_back(self.names);
                self.jobs.push(Job {
                    name: self.names,
                    kind,
                    at: At::ForPlace,
                    there: true,
                    memory: JobMemory::estimate(kind.bytes),
                    id: None,
                });
                self.names += 1;
                (self.jobs.len() - 1, None)
            }
            Event::Goes(n) => (n, self.goes(n)),
            Event::Leaves(n) => (n, Some(Answer::Left)),
            Event::Late(n) => (n, Some(Answer::Late)),
        };
        let answer = answer.filter(|_| self.jobs[n].there);
        if answer.is_some() {
            self.jobs[n].there = false;
        }
        let job = self.jobs[n];
        if !job.there && !job.at.works() {
            self.for_place.retain(|&name| name != job.name);
            self.for_turn.retain(|&name| name != job.name);
            if let Some(id) = job.id {
                self.line.leave(id);
            }
            self.jobs.remove(n);
        }
        self.give();
        answer.map(|answer| (job.name, answer))
    }

    fn goes(&mut self, n: usize) -> Option<Answer> {
        let capacity = self.line_capacity();
        let job = &mut self.jobs[n];
        let needs = job.kind.bytes + job.kind.more;
        match job.at {
            At::Looks if job.kind.long => {
                job.at = At::ForTurn;
                if job.there {
                    self.for_turn.push_back(job.name);
                }
            }
            At::Looks | At::LooksLong => self.wait_for_memory(n),
            At::Runs if job.kind.more > 0 => {
                let id = job.id.expect("it runs");
                let missing = needs.saturating_sub(job.memory.reserved);
                if missing == 0 || self.line.grow(id, missing) {
                    job.at = At::RunsOn;
                    return None;
                }
                let refused = JobMemoryRefused { total: needs };
                job.memory = job.memory.again(refused, capacity);
                job.id = None;
                self.line.leave(id);
                self.give();
                if self.jobs[n].memory.reserved > capacity {
                    self.jobs[n].at = At::Over;
                    return Some(Answer::TooLarge);
                }
                self.wait_for_memory(n);
            }
            At::Runs | At::RunsOn => {
                job.at = At::Over;
                return Some(Answer::Done);
            }
            at => unreachable!("{at:?} is no work"),
        }
        None
    }

    fn line_capacity(&self) -> usize {
        super::Rules::new(MEMORY, self.places, 64).capacity()
    }

    fn wait_for_memory(&mut self, n: usize) {
        let job = &mut self.jobs[n];
        job.at = At::ForMemory;
        if job.there {
            let id = self.line.join(Origin::Public, job.memory.reserved);
            job.id = Some(id.expect("there is room in the line"));
        }
    }

    fn named(&mut self, name: usize) -> &mut Job {
        let mut jobs = self.jobs.iter_mut();
        jobs.find(|job| job.name == name).expect("it is there")
    }

    /// What is free goes to whoever waits for it.
    fn give(&mut self) {
        while self.jobs.iter().filter(|job| job.at == At::Looks).count() < self.places
            && let Some(name) = self.for_place.pop_front()
        {
            self.named(name).at = At::Looks;
        }
        if !self.jobs.iter().any(|job| job.at == At::LooksLong)
            && let Some(name) = self.for_turn.pop_front()
        {
            self.named(name).at = At::LooksLong;
        }
        for id in self.line.start() {
            let job = self.jobs.iter_mut().find(|job| job.id == Some(id));
            job.expect("it waits").at = At::Runs;
        }
    }

    /// What decides all that can happen next.
    fn key(&self) -> Key {
        let nth = |name: usize| self.jobs.iter().position(|job| job.name == name).unwrap();
        let by_id = |id: JobId| self.jobs.iter().position(|job| job.id == Some(id)).unwrap();
        (
            self.jobs
                .iter()
                .map(|job| (job.kind, job.at, job.there, job.memory.reserved))
                .collect(),
            self.for_place.iter().map(|&name| nth(name)).collect(),
            self.for_turn.iter().map(|&name| nth(name)).collect(),
            self.line.shape(by_id),
        )
    }
}

/// Every state the rules can come to, and the steps from each.
struct Map {
    steps: Vec<Vec<(Event, usize)>>,
}

impl Map {
    fn draw(start: Rules) -> Self {
        let mut seen = HashMap::from([(start.key(), 0)]);
        let mut states = vec![start];
        let mut steps = Vec::new();
        while let Some(from) = states.get(steps.len()).cloned() {
            let mut here = Vec::new();
            for event in from.events() {
                let mut to = from.clone();
                to.take(event);
                let next = *seen.entry(to.key()).or_insert_with(|| {
                    states.push(to);
                    states.len() - 1
                });
                here.push((event, next));
            }
            steps.push(here);
        }
        Self { steps }
    }

    /// The shortest way from `at` to a step that is still to be taken, with that step.
    fn way(&self, at: usize, taken: &[Vec<bool>]) -> Option<Vec<(usize, usize)>> {
        let mut came = HashMap::from([(at, None)]);
        let mut next = VecDeque::from([at]);
        while let Some(state) = next.pop_front() {
            if let Some(new) = taken[state].iter().position(|taken| !taken) {
                let mut way = vec![(state, new)];
                let mut state = state;
                while let Some((before, step)) = came[&state] {
                    way.push((before, step));
                    state = before;
                }
                way.reverse();
                return Some(way);
            }
            for (step, &(_, to)) in self.steps[state].iter().enumerate() {
                came.entry(to).or_insert_with(|| {
                    next.push_back(to);
                    Some((state, step))
                });
            }
        }
        None
    }
}

/// A request to the real executor, whose work goes on when it is told to. The test itself moves it
/// along, so that it knows when everything that could happen has.
struct Request {
    name: usize,
    answers: Option<Pin<Box<dyn Future<Output = anyhow::Result<()>> + Send>>>,
    answer: Option<Answer>,
    deadline: Instant,
    go: mpsc::Sender<()>,
    works_at: Arc<Mutex<Option<At>>>,
}

struct Real {
    executor: Arc<NativeTaskExecutor>,
    image: Arc<Vec<u8>>,
    requests: Vec<Request>,
    first_deadline: Instant,
}

impl Real {
    fn new(places: usize) -> Self {
        let metrics = Metrics::new();
        let length = 5 << 20;
        let image = [
            b"\x89PNG\r\n\x1a\n",
            &u32::to_be_bytes(length)[..],
            b"tEXt",
            &vec![b'x'; length as usize],
        ];
        Self {
            executor: Arc::new(NativeTaskExecutor::new(NativeTaskExecutorSettings {
                max_native_transforms: places,
                worker_queue_capacity: 64,
                memory_budget_bytes: MEMORY,
                native_metrics: metrics.native_transform(),
                transform_metrics: metrics.transform(),
            })),
            image: Arc::new(image.concat()),
            requests: Vec::new(),
            // By the clock that the test sets, and far from the one on the wall.
            first_deadline: tokio::time::Instant::now().into_std() + Duration::from_secs(1 << 20),
        }
    }

    fn ask(&mut self, name: usize, kind: Kind) {
        let (go, told) = mpsc::channel();
        let works_at = Arc::new(Mutex::new(None));
        let works = {
            let (works_at, told) = (Arc::clone(&works_at), Arc::new(Mutex::new(told)));
            move |at: At| {
                let told = told.lock();
                *works_at.lock() = Some(at);
                let _ = told.recv();
                *works_at.lock() = None;
            }
        };
        let (image, looked) = (Arc::clone(&self.image), AtomicBool::new(false));
        let looks = works.clone();
        let cost = move || {
            if !looked.swap(true, Ordering::SeqCst) {
                looks(At::Looks);
            }
            if kind.long {
                ask_to_look(&image)?;
                looks(At::LooksLong);
            }
            Ok(NativeCost::Bytes(kind.bytes))
        };
        let work = move || {
            works(At::Runs);
            if kind.more > 0 {
                claim_more(kind.more)?;
                works(At::RunsOn);
            }
            Ok(())
        };
        let deadline = self.first_deadline + Duration::from_secs(name as u64);
        let executor = Arc::clone(&self.executor);
        self.requests.push(Request {
            name,
            answers: Some(Box::pin(async move {
                executor.run_native(Some(deadline), cost, work).await
            })),
            answer: None,
            deadline,
            go,
            works_at,
        });
    }

    async fn take(&mut self, event: Event, rules: &Rules) {
        match event {
            Event::Ask(kind) => self.ask(rules.names, kind),
            Event::Goes(n) => {
                // Seen to have gone on, and not taken for what it did before.
                *self.requests[n].works_at.lock() = None;
                self.requests[n].go.send(()).expect("it waits to go on");
            }
            Event::Leaves(n) => {
                self.requests[n].answers = None;
                self.requests[n].answer = Some(Answer::Left);
            }
            Event::Late(n) => {
                let now = tokio::time::Instant::now().into_std();
                let soon = self.requests[n].deadline + Duration::from_millis(2);
                tokio::time::advance(soon - now).await;
            }
        }
    }

    /// Every request goes as far as it can.
    fn go_on(&mut self) {
        for request in &mut self.requests {
            let Some(answers) = &mut request.answers else {
                continue;
            };
            let Poll::Ready(result) = answers
                .as_mut()
                .poll(&mut Context::from_waker(Waker::noop()))
            else {
                continue;
            };
            request.answers = None;
            request.answer = Some(match result {
                Ok(()) => Answer::Done,
                Err(error) => match (error.downcast_ref(), error.downcast_ref()) {
                    (Some(MediaError::TooLargeToProcess), _) => Answer::TooLarge,
                    (Some(MediaError::RequestTimeout), _)
                    | (_, Some(TimedSemaphoreError::RequestTimeout)) => Answer::Late,
                    _ => panic!("{error:?}"),
                },
            });
        }
    }

    /// Whether this is where the rules are.
    fn is_at(&self, rules: &Rules, answered: Option<(usize, Answer)>) -> bool {
        let working = rules.jobs.iter().filter(|job| job.at.works()).count();
        // Whoever worked until now has told its request, which has gone on with that.
        if self.executor.tasks.inner.active.load(Ordering::Acquire) != working as u64 {
            return false;
        }
        let jobs = self.executor.fork_admission.jobs.lock();
        let turns = self.executor.fork_admission.long_looks.available_permits();
        let long_looks = rules.jobs.iter().filter(|job| job.at == At::LooksLong);
        (jobs.line.used(), jobs.line.running(), jobs.line.waiting())
            == (
                rules.line.used(),
                rules.line.running(),
                rules.line.waiting(),
            )
            && jobs.waiting.len() == jobs.line.waiting()
            && turns + long_looks.count() == 1
            && self.requests.iter().all(|request| {
                let job = rules.jobs.iter().find(|job| job.name == request.name);
                let works_at = job.map(|job| job.at).filter(|at| at.works());
                let answer = answered.filter(|(name, _)| *name == request.name);
                *request.works_at.lock() == works_at
                    && request.answer == answer.map(|(_, answer)| answer)
            })
    }

    async fn settle(&mut self, rules: &Rules, answered: Option<(usize, Answer)>) -> bool {
        let began = Instant::now();
        self.go_on();
        while !self.is_at(rules, answered) {
            if began.elapsed() > Duration::from_secs(10) {
                return false;
            }
            tokio::task::yield_now().await;
            self.go_on();
        }
        for request in &mut self.requests {
            request.answer = None;
        }
        let there = |name| rules.jobs.iter().any(|job| job.name == name);
        self.requests.retain(|request| there(request.name));
        true
    }
}

/// Goes through every step that the rules can take, and gives the number of states.
async fn goes_as_the_rules_say(places: usize, kinds: &'static [Kind]) -> usize {
    let (mut rules, mut real) = (Rules::new(places, kinds), Real::new(places));
    let map = Map::draw(rules.clone());
    let steps = map.steps.iter();
    let mut taken: Vec<Vec<bool>> = steps.map(|steps| vec![false; steps.len()]).collect();
    let mut at = 0;
    let mut story = Vec::new();
    while let Some(way) = map.way(at, &taken) {
        for (state, step) in way {
            let (event, to) = map.steps[state][step];
            real.take(event, &rules).await;
            let answered = rules.take(event);
            story.push(event);
            if !real.settle(&rules, answered).await {
                let works: Vec<_> = real.requests.iter().map(|it| *it.works_at.lock()).collect();
                let last = &story[story.len().saturating_sub(12)..];
                let jobs = &rules.jobs;
                panic!(
                    "after {last:#?}\nexpected {jobs:#?}\nand {answered:?}, but they work at {works:?}"
                );
            }
            taken[state][step] = true;
            at = to;
        }
    }
    map.steps.len()
}

#[tokio::test(start_paused = true)]
async fn whenever_requests_come_and_go_everything_goes_as_the_rules_say() {
    assert!(goes_as_the_rules_say(1, &KINDS).await > 2000);
    // All kinds have 13,000 states here, and take a minute.
    assert!(goes_as_the_rules_say(2, &KINDS[1..3]).await > 1000);
}
