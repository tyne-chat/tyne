// SPDX-License-Identifier: AGPL-3.0-or-later

//! Fork: the order in which native jobs get memory and a place to run (tyne-chat/tyne#885). Only
//! the rules: `fork_admission.rs` has the waiting.
//!
//! A job says how much memory it needs and waits in one of five lines:
//!
//! - **small** jobs (emoji, avatars, thumbnails of small pictures), those of an upload first. A
//!   share of the memory, the floor, and a place are always theirs, so they keep going whatever
//!   else runs;
//! - **uploads**: the steps of a message that is being sent, before anything the public asks for;
//! - **ordinary** jobs of the public, which leave some memory and places to uploads;
//! - **large** ones, one at a time.
//!
//! Nothing overtakes the first of the others for long. When it has no room, no other job but small
//! ones starts, and those only within the floor, so that what it needs comes free. After a large
//! job has started, the ordinary ones that were waiting go before the next large one.

use crate::server::fork_origin::Origin;
use std::collections::{BTreeMap, VecDeque};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) struct Rules {
    pub(super) memory: usize,
    /// What only small jobs may use.
    pub(super) floor: usize,
    /// What ordinary jobs of the public leave to uploads.
    pub(super) kept_for_uploads: usize,
    /// The most a small job needs.
    pub(super) small: usize,
    /// The least a large job needs.
    pub(super) large: usize,
    pub(super) places: usize,
    /// The jobs that may wait, of small ones, of uploads and of all others.
    pub(super) small_waiting: usize,
    pub(super) uploads_waiting: usize,
    pub(super) public_waiting: usize,
}

impl Rules {
    pub(super) fn new(memory: usize, places: usize, public_waiting: usize) -> Self {
        const MIB: usize = 1 << 20;
        let floor = (memory / 8).min(64 * MIB);
        Self {
            memory,
            floor,
            kept_for_uploads: (memory / 8).min(128 * MIB),
            small: floor.min(48 * MIB),
            large: memory / 4,
            places: places.max(1),
            small_waiting: public_waiting.saturating_mul(4),
            uploads_waiting: public_waiting,
            public_waiting,
        }
    }

    /// The most a job can have.
    pub(super) fn capacity(&self) -> usize {
        self.memory - self.floor
    }

    /// All the jobs that may wait.
    pub(super) fn most_waiting(&self) -> usize {
        // Uploads wait in two lines.
        self.small_waiting + 2 * self.uploads_waiting + self.public_waiting
    }

    /// Places that uploads, and the public's jobs that are not small, may take: some are left for
    /// each other and for small ones.
    fn places_each(&self) -> usize {
        (self.places - self.places / 4).max(1)
    }

    fn small_places(&self) -> usize {
        (self.places - 1).max(1)
    }
}

#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub(super) enum Lane {
    SmallUpload,
    Small,
    Upload,
    Ordinary,
    Large,
}

const LANES: usize = 5;

impl Lane {
    fn is_small(self) -> bool {
        matches!(self, Self::SmallUpload | Self::Small)
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) struct LineFull;

pub(super) type JobId = u64;

#[derive(Clone, Copy, Debug)]
struct Job {
    id: JobId,
    bytes: usize,
}

#[derive(Clone, Copy, Debug)]
struct Running {
    lane: Lane,
    bytes: usize,
}

#[derive(Clone, Debug)]
pub(super) struct Line {
    rules: Rules,
    waiting: [VecDeque<Job>; LANES],
    running: BTreeMap<JobId, Running>,
    /// The ordinary jobs that go before the next large one.
    before_large: usize,
    next_id: JobId,
}

impl Line {
    pub(super) fn new(rules: Rules) -> Self {
        assert!(rules.floor < rules.memory && rules.small <= rules.floor);
        Self {
            rules,
            waiting: Default::default(),
            running: BTreeMap::new(),
            before_large: 0,
            next_id: 0,
        }
    }

    /// A job that needs `bytes`, at most what one can have, waits for them.
    pub(super) fn join(&mut self, origin: Origin, bytes: usize) -> Result<JobId, LineFull> {
        assert!(bytes <= self.rules.capacity());
        let small = bytes <= self.rules.small;
        let (lane, waiting, most) = match origin {
            Origin::Upload if small => (
                Lane::SmallUpload,
                self.waiting_in(Lane::SmallUpload),
                self.rules.uploads_waiting,
            ),
            Origin::Upload => (
                Lane::Upload,
                self.waiting_in(Lane::Upload),
                self.rules.uploads_waiting,
            ),
            Origin::Public if small => (
                Lane::Small,
                self.waiting_in(Lane::Small),
                self.rules.small_waiting,
            ),
            Origin::Public => (
                if bytes > self.rules.large {
                    Lane::Large
                } else {
                    Lane::Ordinary
                },
                self.waiting_in(Lane::Ordinary) + self.waiting_in(Lane::Large),
                self.rules.public_waiting,
            ),
        };
        if waiting >= most {
            return Err(LineFull);
        }
        let id = self.next_id;
        self.next_id += 1;
        self.waiting[lane as usize].push_back(Job { id, bytes });
        Ok(id)
    }

    /// The jobs that may start now, in order. They count as running.
    pub(super) fn start(&mut self) -> Vec<JobId> {
        let mut started = Vec::new();
        while let Some(lane) = self.next_lane() {
            let job = self.waiting[lane as usize]
                .pop_front()
                .expect("a lane that is next has a job");
            match lane {
                Lane::Large => self.before_large = self.waiting_in(Lane::Ordinary),
                Lane::Ordinary => self.before_large = self.before_large.saturating_sub(1),
                _ => {}
            }
            self.running.insert(
                job.id,
                Running {
                    lane,
                    bytes: job.bytes,
                },
            );
            started.push(job.id);
        }
        started
    }

    /// More memory for a job that runs. It never waits: it holds what others wait for.
    pub(super) fn grow(&mut self, id: JobId, bytes: usize) -> bool {
        let used = self.used();
        let used_by_small = self.used_by_small();
        let Some(job) = self.running.get_mut(&id) else {
            return false;
        };
        let Some(total) = job.bytes.checked_add(bytes) else {
            return false;
        };
        // The floor is for small jobs, and one that has grown is none.
        let stays_small = job.lane.is_small() && total <= self.rules.small;
        let own = if job.lane.is_small() { 0 } else { job.bytes };
        let by_others = used - used_by_small - own;
        if used + bytes > self.rules.memory
            || (!stays_small && by_others + total > self.rules.capacity())
        {
            return false;
        }
        job.bytes = total;
        if job.lane.is_small() && !stays_small {
            job.lane = match job.lane {
                Lane::SmallUpload => Lane::Upload,
                _ => Lane::Ordinary,
            };
        }
        true
    }

    /// A job is done, or nobody waits for it any more.
    pub(super) fn leave(&mut self, id: JobId) {
        if self.running.remove(&id).is_some() {
            return;
        }
        for lane in &mut self.waiting {
            if let Some(at) = lane.iter().position(|job| job.id == id) {
                lane.remove(at);
                break;
            }
        }
        self.before_large = self.before_large.min(self.waiting_in(Lane::Ordinary));
    }

    pub(super) fn reserved(&self, id: JobId) -> usize {
        self.running.get(&id).map_or(0, |job| job.bytes)
    }

    pub(super) fn used(&self) -> usize {
        self.running.values().map(|job| job.bytes).sum()
    }

    pub(super) fn running(&self) -> usize {
        self.running.len()
    }

    pub(super) fn waiting(&self) -> usize {
        self.waiting.iter().map(VecDeque::len).sum()
    }

    fn waiting_in(&self, lane: Lane) -> usize {
        self.waiting[lane as usize].len()
    }

    fn used_by_small(&self) -> usize {
        self.running
            .values()
            .filter(|job| job.lane.is_small())
            .map(|job| job.bytes)
            .sum()
    }

    fn running_where(&self, include: impl Fn(Lane) -> bool) -> usize {
        self.running
            .values()
            .filter(|job| include(job.lane))
            .count()
    }

    fn next_lane(&self) -> Option<Lane> {
        if self.running.len() >= self.rules.places {
            return None;
        }
        let first = self.first_of_the_others();
        if let Some(lane) = first
            && self.has_room(lane)
        {
            return Some(lane);
        }
        let small = [Lane::SmallUpload, Lane::Small]
            .into_iter()
            .find(|lane| self.waiting_in(*lane) > 0)?;
        (self.running_where(Lane::is_small) < self.rules.small_places()
            && self.small_has_room(small, first.is_some()))
        .then_some(small)
    }

    /// Whose turn it is among the jobs that are not small, if it has a place.
    fn first_of_the_others(&self) -> Option<Lane> {
        let places = self.rules.places_each();
        if self.waiting_in(Lane::Upload) > 0
            && self.running_where(|lane| lane == Lane::Upload) < places
        {
            return Some(Lane::Upload);
        }
        let public = |lane| matches!(lane, Lane::Ordinary | Lane::Large);
        if self.running_where(public) >= places {
            return None;
        }
        let large_is_next = self.waiting_in(Lane::Large) > 0
            && self.running_where(|lane| lane == Lane::Large) == 0
            && self.before_large == 0;
        if large_is_next {
            Some(Lane::Large)
        } else {
            (self.waiting_in(Lane::Ordinary) > 0).then_some(Lane::Ordinary)
        }
    }

    fn has_room(&self, lane: Lane) -> bool {
        let Some(job) = self.waiting[lane as usize].front() else {
            return false;
        };
        let used = self.used();
        let used_by_others = used - self.used_by_small();
        // Alone, any job can start.
        let kept = if lane == Lane::Ordinary && used_by_others > 0 {
            self.rules.kept_for_uploads
        } else {
            0
        };
        used + job.bytes <= self.rules.memory
            && used_by_others + job.bytes + kept <= self.rules.capacity()
    }

    fn small_has_room(&self, lane: Lane, another_waits: bool) -> bool {
        let Some(job) = self.waiting[lane as usize].front() else {
            return false;
        };
        self.used() + job.bytes <= self.rules.memory
            && (!another_waits || self.used_by_small() + job.bytes <= self.rules.floor)
    }
}

/// The jobs that run and those that wait, each as its number, and `before_large`.
#[cfg(test)]
pub(super) type Shape = (Vec<(usize, Lane)>, Vec<Vec<usize>>, usize);

#[cfg(test)]
impl Line {
    /// What decides whose turn it is, with numbers for the jobs that do not depend on how many there
    /// have been.
    pub(super) fn shape(&self, number: impl Fn(JobId) -> usize) -> Shape {
        let running = self.running.iter();
        let mut running: Vec<_> = running.map(|(&id, job)| (number(id), job.lane)).collect();
        running.sort_unstable();
        let waiting = self.waiting.iter();
        let waiting = waiting.map(|lane| lane.iter().map(|job| number(job.id)).collect());
        (running, waiting.collect(), self.before_large)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::{BTreeSet, HashSet};

    const RULES: Rules = Rules {
        memory: 100,
        floor: 10,
        kept_for_uploads: 15,
        small: 5,
        large: 25,
        places: 8,
        small_waiting: 1000,
        uploads_waiting: 1000,
        public_waiting: 1000,
    };

    fn join(line: &mut Line, origin: Origin, bytes: usize) -> JobId {
        line.join(origin, bytes).expect("the line is not full")
    }

    /// Nothing is over a limit, and somebody can always start when nobody runs.
    fn check(line: &Line) {
        let rules = &line.rules;
        let others = line.used() - line.used_by_small();
        assert!(line.used() <= rules.memory, "{line:?}");
        assert!(others <= rules.capacity(), "{line:?}");
        assert!(line.running() <= rules.places, "{line:?}");
        assert!(
            line.next_lane().is_none(),
            "all that can start has: {line:?}"
        );
        if line.running() == 0 {
            assert_eq!(line.waiting(), 0, "nobody runs, and they wait: {line:?}");
        }
    }

    #[test]
    fn the_shares_fit_a_small_and_a_large_proxy() {
        const MIB: usize = 1 << 20;
        let large = Rules::new(1280 * MIB, 8, 64);
        assert_eq!(large.capacity(), 1216 * MIB);
        assert_eq!(large.small, 48 * MIB);
        assert_eq!((large.places_each(), large.small_places()), (6, 7));
        let small = Rules::new(320 * MIB, 2, 64);
        assert_eq!(small.floor, 40 * MIB);
        assert_eq!((small.places_each(), small.small_places()), (2, 1));
        let least = Rules::new(1, 1, 0);
        Line::new(least);
    }

    #[test]
    fn a_job_waits_for_memory_and_gets_it_in_turn() {
        let mut line = Line::new(RULES);
        let first = join(&mut line, Origin::Public, 25);
        let second = join(&mut line, Origin::Public, 25);
        let third = join(&mut line, Origin::Public, 25);
        let fourth = join(&mut line, Origin::Public, 25);
        // 75 of 100, less the floor and what is kept for uploads.
        assert_eq!(line.start(), [first, second, third]);
        line.leave(second);
        assert_eq!(line.start(), [fourth]);
        check(&line);
    }

    #[test]
    fn an_upload_goes_first_and_finds_room() {
        let mut line = Line::new(RULES);
        for _ in 0..20 {
            join(&mut line, Origin::Public, 20);
        }
        line.start();
        let upload = join(&mut line, Origin::Upload, 15);
        assert_eq!(line.start(), [upload], "kept for it");
        let next = join(&mut line, Origin::Upload, 30);
        let running: Vec<JobId> = line.running.keys().copied().collect();
        for (done, id) in running.into_iter().enumerate() {
            line.leave(id);
            let started = line.start();
            check(&line);
            if !started.is_empty() {
                assert_eq!(started[0], next, "before the public's, after {done}");
                return;
            }
        }
        panic!("the upload never started");
    }

    #[test]
    fn small_jobs_keep_going_while_a_large_one_waits_and_runs() {
        let mut line = Line::new(RULES);
        let ordinary = join(&mut line, Origin::Public, 20);
        line.start();
        let large = join(&mut line, Origin::Public, 90);
        let behind = join(&mut line, Origin::Public, 20);
        assert!(line.start().is_empty(), "nobody overtakes the large one");
        let small: Vec<JobId> = (0..4).map(|_| join(&mut line, Origin::Public, 5)).collect();
        assert_eq!(line.start(), small[..2], "within the floor");
        line.leave(ordinary);
        assert_eq!(line.start(), [large]);
        line.leave(small[0]);
        assert_eq!(line.start(), [small[2]], "beside the large one");
        line.leave(large);
        assert_eq!(line.start(), [behind, small[3]]);
        check(&line);
    }

    #[test]
    fn large_and_ordinary_jobs_take_turns() {
        let mut line = Line::new(RULES);
        let large: Vec<JobId> = (0..3)
            .map(|_| join(&mut line, Origin::Public, 80))
            .collect();
        assert_eq!(line.start(), [large[0]]);
        let ordinary: Vec<JobId> = (0..2)
            .map(|_| join(&mut line, Origin::Public, 20))
            .collect();
        line.leave(large[0]);
        // They came after the second large one, and did not wait at its start.
        assert_eq!(line.start(), [large[1]]);
        line.leave(large[1]);
        assert_eq!(line.start(), ordinary, "before the third");
        for id in ordinary {
            line.leave(id);
        }
        assert_eq!(line.start(), [large[2]]);
        check(&line);
    }

    #[test]
    fn a_job_grows_while_there_is_room_and_may_stop_being_small() {
        let mut line = Line::new(RULES);
        let small = join(&mut line, Origin::Public, 5);
        let other = join(&mut line, Origin::Public, 60);
        line.start();
        assert!(line.grow(small, 25));
        assert_eq!(line.used_by_small(), 0);
        assert!(!line.grow(small, 1), "the rest is for small ones");
        assert!(!line.grow(other, 1));
        line.leave(other);
        assert!(line.grow(small, 60));
        assert_eq!(line.reserved(small), 90);
        assert!(!line.grow(small, usize::MAX));
        check(&line);
    }

    #[test]
    fn a_full_line_turns_away_only_its_own() {
        let mut line = Line::new(Rules {
            small_waiting: 1,
            uploads_waiting: 1,
            public_waiting: 1,
            places: 1,
            ..RULES
        });
        join(&mut line, Origin::Public, 90);
        assert_eq!(line.join(Origin::Public, 20), Err(LineFull));
        join(&mut line, Origin::Upload, 20);
        assert_eq!(line.join(Origin::Upload, 20), Err(LineFull));
        join(&mut line, Origin::Upload, 1);
        join(&mut line, Origin::Public, 1);
        assert_eq!(line.join(Origin::Public, 1), Err(LineFull));
    }

    #[derive(Clone, Copy, Debug)]
    enum Step {
        Join(bool, usize),
        /// The nth of all jobs there are.
        Leave(usize),
        Grow(usize, usize),
    }

    impl Step {
        fn take(self, line: &mut Line) {
            let nth = |line: &Line, n: usize| {
                let mut ids: BTreeSet<JobId> = line.running.keys().copied().collect();
                ids.extend(line.waiting.iter().flatten().map(|job| job.id));
                ids.into_iter().nth(n)
            };
            match self {
                Self::Join(upload, bytes) => {
                    let origin = if upload {
                        Origin::Upload
                    } else {
                        Origin::Public
                    };
                    let _ = line.join(origin, bytes);
                }
                Self::Leave(n) => {
                    if let Some(id) = nth(line, n) {
                        line.leave(id);
                    }
                }
                Self::Grow(n, bytes) => {
                    if let Some(id) = nth(line, n) {
                        line.grow(id, bytes);
                    }
                }
            }
            line.start();
        }
    }

    /// What decides everything that can happen next, without the names of the jobs.
    fn shape(line: &Line) -> (Vec<(Lane, usize)>, Vec<Vec<usize>>, usize) {
        let running = line.running.values().map(|job| (job.lane, job.bytes));
        let waiting = line
            .waiting
            .iter()
            .map(|lane| lane.iter().map(|job| job.bytes).collect());
        (running.collect(), waiting.collect(), line.before_large)
    }

    /// Every order of events with few jobs, on the code that production runs.
    #[test]
    fn no_order_of_events_breaks_a_limit_or_leaves_everyone_waiting() {
        for places in [1, 2, 4] {
            let rules = Rules {
                memory: 8,
                floor: 2,
                kept_for_uploads: 1,
                small: 1,
                large: 3,
                places,
                small_waiting: 2,
                uploads_waiting: 2,
                public_waiting: 2,
            };
            let mut steps = Vec::new();
            for bytes in [1, 3, 4, 6] {
                steps.extend([Step::Join(false, bytes), Step::Join(true, bytes)]);
            }
            steps.extend((0..5).map(Step::Leave));
            steps.extend((0..3).flat_map(|n| [Step::Grow(n, 1), Step::Grow(n, 3)]));

            let mut seen = HashSet::new();
            let mut paths = VecDeque::from([Vec::new()]);
            while let Some(path) = paths.pop_front() {
                for step in &steps {
                    let mut line = Line::new(rules);
                    let path: Vec<Step> = path.iter().chain([step]).copied().collect();
                    path.iter().for_each(|step| step.take(&mut line));
                    check(&line);
                    if path.len() < 8
                        && line.running() + line.waiting() <= 5
                        && seen.insert(shape(&line))
                    {
                        paths.push_back(path);
                    }
                }
            }
            assert!(seen.len() > 1000, "{} states", seen.len());
        }
    }

    /// Whoever waits gets a turn, even if others keep coming, as long as jobs end.
    #[test]
    fn everyone_gets_a_turn() {
        for (origin, bytes) in [
            (Origin::Public, 1),
            (Origin::Public, 20),
            (Origin::Public, 90),
            (Origin::Upload, 1),
            (Origin::Upload, 90),
        ] {
            let mut line = Line::new(RULES);
            // Uploads go before the public's, so the crowd is the public.
            let crowd = [1, 5, 20, 24, 30, 90];
            for n in 0..60 {
                join(&mut line, Origin::Public, crowd[n % crowd.len()]);
            }
            line.start();
            let mine = join(&mut line, origin, bytes);
            let mut ended = 0;
            while line.reserved(mine) == 0 {
                line.start();
                check(&line);
                let (&oldest, _) = line.running.first_key_value().expect("someone runs");
                line.leave(oldest);
                join(&mut line, Origin::Public, crowd[ended % crowd.len()]);
                ended += 1;
                assert!(ended < 200, "{bytes} still waits after {ended} jobs");
                line.start();
            }
        }
    }
}
