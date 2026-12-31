// SPDX-License-Identifier: AGPL-3.0-or-later

//! Fork: the memory of one native job, reserved before it starts and held to while it runs.
//!
//! An estimate can only read what a file says about itself, and a file can say anything. So a job
//! starts with what its header suggests, and the native code asks again where the truth shows
//! (`native_shim/fork_job_memory.c`):
//!
//! - when a decoder wants its first frame, which has the real size, chroma and bit depth, and at
//!   each further frame it keeps;
//! - when a frame is scaled for output;
//! - before a cover picture is stripped, and when drawing an SVG takes more than most
//!   (`native_shim/fork_svg.c`);
//! - whenever a demuxer reads on: under jemalloc, which production runs on, against what the
//!   job's thread has really allocated, whatever it is for.
//!
//! The reservation grows if the budget has room. If it has not, the job stops, and the error says
//! what it needed ([`JobMemoryRefused`]), so that it can wait for that much and start again.

use super::fork_container_tables::{ImplausibleTables, sample_tables};
use super::{MediaError, NativeCost};
use crate::{byte_budget::ByteReservation, image_quality::ImageQuality, mime};
use libc::{c_int, c_void, size_t};
use std::{marker::PhantomData, ptr};

/// Codec tables, buffers and packets of a video job, whatever its size.
const VIDEO_FIXED_BYTES: usize = 16 << 20;
/// Frames nobody has to ask for: a 1080p decoder with its references.
const VIDEO_FRAME_BYTES: usize = 48 << 20;
/// Copying the streams into a new container, with both containers' buffers.
const REMUX_FIXED_BYTES: usize = 40 << 20;
/// The packets on their way: every size leaves freed memory that the next cannot use, up to about
/// the size of the file, or ten frames of the largest video.
const MOST_PACKET_BYTES: usize = 96 << 20;
/// The muxer's entry for a sample, next to the demuxer's.
const MUXER_TABLES_PER_DEMUXER_TABLES: usize = 3;
/// A scaled frame as RGBA, as 16-bit RGBA before tone mapping, and once more to turn it.
const FRAME_OUTPUT_BYTES_PER_PIXEL: usize = 16;
/// The same frame while it is encoded: the frame, and libwebp's copies.
const STILL_BYTES_PER_PIXEL: usize = 22;
const LOSSLESS_STILL_BYTES_PER_PIXEL: usize = 48;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct JobMemory {
    /// The job's input, which is in memory while it runs.
    pub input: usize,
    /// What the job may use before it has to ask.
    pub reserved: usize,
    /// What `reserved` was before the job had to begin again with more.
    pub estimated: usize,
    /// The share of `reserved` that decoded frames and output leave alone.
    pub fixed: usize,
    pub output_bytes_per_pixel: usize,
}

/// What a video or audio job makes of its input.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum AvWork {
    /// Facts and a placeholder.
    Metadata,
    /// An encoded picture of a frame.
    Still(ImageQuality),
    /// The same streams in a new container.
    Remux,
}

impl JobMemory {
    /// What the budget must have for the job to start.
    pub fn total(&self) -> usize {
        self.input.saturating_add(self.reserved)
    }

    /// An estimate that has the input and everything else in one sum.
    pub fn estimate(bytes: usize) -> Self {
        Self {
            input: 0,
            reserved: bytes,
            estimated: bytes,
            fixed: 0,
            output_bytes_per_pixel: 0,
        }
    }

    /// The same job once it is known to need `total` in all.
    pub fn raised_to(&self, total: usize) -> Self {
        Self {
            reserved: total.saturating_sub(self.input).max(self.reserved),
            ..*self
        }
    }

    /// The same job to begin with after it was refused: a quarter more than it had asked for, so
    /// that a decoder asking frame by frame is done in a few rounds.
    pub fn again(&self, refused: JobMemoryRefused, capacity: usize) -> Self {
        let total = refused.total.saturating_add(refused.total / 4);
        self.raised_to(total.min(capacity).max(refused.total))
    }
}

/// `held` is how much of the input is in memory: all of it, or nothing of a mapped file.
pub fn av_job_cost(input: &[u8], held: usize, work: AvWork) -> Result<NativeCost, MediaError> {
    let tables = if may_be_mp4(input) {
        sample_tables(input).map_err(|ImplausibleTables| MediaError::MediaDecodeFailed)?
    } else {
        Default::default()
    };
    let (fixed, frames, output_bytes_per_pixel) = match work {
        AvWork::Metadata => (
            VIDEO_FIXED_BYTES,
            VIDEO_FRAME_BYTES,
            FRAME_OUTPUT_BYTES_PER_PIXEL,
        ),
        AvWork::Still(ImageQuality::Lossless) => (
            VIDEO_FIXED_BYTES,
            VIDEO_FRAME_BYTES,
            LOSSLESS_STILL_BYTES_PER_PIXEL,
        ),
        AvWork::Still(_) => (VIDEO_FIXED_BYTES, VIDEO_FRAME_BYTES, STILL_BYTES_PER_PIXEL),
        AvWork::Remux => (
            REMUX_FIXED_BYTES
                .saturating_add(input.len().min(MOST_PACKET_BYTES))
                .saturating_add(tables.bytes.saturating_mul(MUXER_TABLES_PER_DEMUXER_TABLES)),
            0,
            0,
        ),
    };
    let fixed = fixed.saturating_add(tables.bytes);
    let reserved = fixed.saturating_add(frames);
    Ok(NativeCost::Job(JobMemory {
        input: held,
        reserved,
        estimated: reserved,
        fixed,
        output_bytes_per_pixel,
    }))
}

/// Every file the MP4 demuxer might open. The others have signatures of their own.
fn may_be_mp4(input: &[u8]) -> bool {
    let other_container = input.starts_with(b"\x1A\x45\xDF\xA3")
        || input.starts_with(b"RIFF")
        || input.starts_with(b"OggS")
        || input.starts_with(b"FLV\x01")
        || input.starts_with(b"fLaC")
        || input.starts_with(b"ID3")
        || input.starts_with(b"\x30\x26\xB2\x75")
        || input.starts_with(b"FORM")
        // A frame of MP3 or AAC, unless it is followed by the name of a box.
        || (input.starts_with(b"\xFF")
            && input
                .get(4..8)
                .is_some_and(|name| !name.iter().all(u8::is_ascii_alphabetic)));
    !other_container && mime::sniff(input).mime != "video/mp2t"
}

impl NativeCost {
    /// What any job is held to: an estimate in one sum is a limit too.
    pub fn fork_job(self, capacity: usize) -> JobMemory {
        match self {
            NativeCost::Job(job) => job,
            NativeCost::Bytes(bytes) => JobMemory::estimate(bytes),
            NativeCost::UpToBudget(bytes) => JobMemory::estimate(bytes.min(capacity)),
        }
    }
}

/// The budget had no room for what the media turned out to need.
#[derive(Clone, Copy, Debug, Eq, PartialEq, thiserror::Error)]
#[error("the media needs {total} bytes")]
pub struct JobMemoryRefused {
    pub total: usize,
}

impl JobMemoryRefused {
    /// What it means for a request: with a budget this large it can never be done, or it can be
    /// tried again when others are done.
    pub fn error(self, capacity: usize) -> MediaError {
        if self.total > capacity {
            MediaError::TooLargeToProcess
        } else {
            MediaError::AllocationFailed
        }
    }
}

#[repr(C)]
struct NativeJobMemory {
    reserved: size_t,
    estimated: size_t,
    fixed: size_t,
    output_bytes_per_pixel: size_t,
    grow: Option<unsafe extern "C" fn(*mut c_void, size_t) -> c_int>,
    opaque: *mut c_void,
}

unsafe extern "C" {
    fn fluxer_fork_job_memory_begin(job: *const NativeJobMemory);
    fn fluxer_fork_job_memory_end() -> size_t;
    fn fluxer_fork_job_memory_current() -> *mut NativeJob;
    fn fluxer_fork_job_memory_more(job: *mut NativeJob, bytes: size_t) -> c_int;
}

#[repr(C)]
struct NativeJob {
    _opaque: [u8; 0],
}

/// Asks for `bytes` on top of the estimate of the job this thread runs, for work inside it that
/// nobody could foresee. After a refusal the job's result does not count.
pub(super) fn claim_more(bytes: usize) -> Result<(), MediaError> {
    match unsafe { fluxer_fork_job_memory_more(fluxer_fork_job_memory_current(), bytes) } {
        0 => Ok(()),
        _ => Err(MediaError::AllocationFailed),
    }
}

struct Growth<'a> {
    input: usize,
    reservation: &'a mut ByteReservation,
}

unsafe extern "C" fn grow(opaque: *mut c_void, reserved: size_t) -> c_int {
    let growth = unsafe { &mut *opaque.cast::<Growth<'_>>() };
    let total = growth.input.saturating_add(reserved);
    let additional = total.saturating_sub(growth.reservation.amount());
    if growth.reservation.try_grow(additional) {
        0
    } else {
        -1
    }
}

/// Ends the job also when the work panics: the thread goes back to the pool.
struct RunningJob<'a, 'b> {
    growth: PhantomData<&'a mut Growth<'b>>,
}

impl RunningJob<'_, '_> {
    fn end(self) -> usize {
        let refused = unsafe { fluxer_fork_job_memory_end() };
        std::mem::forget(self);
        refused
    }
}

impl Drop for RunningJob<'_, '_> {
    fn drop(&mut self) {
        unsafe { fluxer_fork_job_memory_end() };
    }
}

/// Runs a job's native work on this thread within its reservation. A refusal takes the place of
/// whatever the work returned: it may have read a truncated file.
pub fn run_within<T>(
    memory: JobMemory,
    reservation: &mut ByteReservation,
    work: impl FnOnce() -> T,
) -> Result<T, JobMemoryRefused> {
    let mut growth = Growth {
        input: memory.input,
        reservation,
    };
    let native = NativeJobMemory {
        reserved: memory.reserved,
        estimated: memory.estimated,
        fixed: memory.fixed,
        output_bytes_per_pixel: memory.output_bytes_per_pixel,
        grow: Some(grow),
        opaque: ptr::from_mut(&mut growth).cast(),
    };
    unsafe { fluxer_fork_job_memory_begin(&native) };
    let running = RunningJob {
        growth: PhantomData,
    };
    let output = work();
    match running.end() {
        0 => Ok(output),
        refused => Err(JobMemoryRefused {
            total: memory.input.saturating_add(refused),
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::byte_budget::ByteBudget;

    fn run<T>(
        memory: JobMemory,
        capacity: usize,
        work: impl FnOnce() -> T,
    ) -> (Result<T, JobMemoryRefused>, usize) {
        let mut reservation = ByteBudget::new(capacity)
            .try_reserve(memory.total())
            .expect("the job can start");
        let output = run_within(memory, &mut reservation, work);
        (output, reservation.amount())
    }

    #[test]
    fn a_job_gets_more_while_there_is_room() {
        let memory = JobMemory {
            input: 100,
            ..JobMemory::estimate(1000)
        };
        let (output, reserved) = run(memory, 5000, || {
            claim_more(300).unwrap();
            claim_more(200).unwrap();
        });
        assert_eq!(output, Ok(()));
        assert_eq!(reserved, 1600);
    }

    #[test]
    fn a_refused_job_is_over_and_says_what_it_needs() {
        let memory = JobMemory::estimate(1000);
        let (output, reserved) = run(memory, 1200, || {
            assert!(claim_more(300).is_err());
            assert!(claim_more(0).is_err(), "it stays refused");
        });
        assert_eq!(output, Err(JobMemoryRefused { total: 1300 }));
        assert_eq!(reserved, 1000);
        // Begun again with that much, the same question is answered.
        let (output, reserved) = run(memory.raised_to(1300), 1300, || claim_more(300).unwrap());
        assert_eq!(output, Ok(()));
        assert_eq!(reserved, 1300);
    }

    #[test]
    fn a_panic_ends_the_job() {
        let caught = std::panic::catch_unwind(|| {
            run(JobMemory::estimate(10), 10, || panic!("the work panics")).1
        });
        assert!(caught.is_err());
        assert!(claim_more(usize::MAX).is_ok(), "no job, no limit");
    }
}
