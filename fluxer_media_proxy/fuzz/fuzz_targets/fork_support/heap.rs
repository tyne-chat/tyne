// SPDX-License-Identifier: AGPL-3.0-or-later

//! What is allocated at any moment, by every library and thread, as the sanitizer sees it. With
//! `FORK_FUZZ_TRACE=<bytes>` every allocation of that size or more is printed, with where it is
//! made.
//!
//! Production's allocator tells a job what its thread has allocated. Here `mallctl` does, in its
//! place.

use std::{
    cell::Cell,
    ffi::{CStr, c_char, c_int, c_void},
    sync::atomic::{AtomicIsize, AtomicUsize, Ordering},
};

unsafe extern "C" {
    fn __sanitizer_install_malloc_and_free_hooks(
        malloc: extern "C" fn(*const c_void, usize),
        free: extern "C" fn(*const c_void),
    ) -> c_int;
    fn __sanitizer_get_allocated_size(block: *const c_void) -> usize;
    fn __sanitizer_print_stack_trace();
}

static LIVE: AtomicIsize = AtomicIsize::new(0);
static PEAK: AtomicIsize = AtomicIsize::new(0);
static TRACED: AtomicUsize = AtomicUsize::new(usize::MAX);

thread_local! {
    static ALLOCATED_HERE: Cell<u64> = const { Cell::new(0) };
    static FREED_HERE: Cell<u64> = const { Cell::new(0) };
}

/// As much of jemalloc's as `fork_job_memory.c` asks for.
///
/// # Safety
///
/// `name` is a C string, and `old` has room for what it names.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn mallctl(
    name: *const c_char,
    old: *mut c_void,
    _old_size: *mut usize,
    _new: *mut c_void,
    _new_size: usize,
) -> c_int {
    let counter = match unsafe { CStr::from_ptr(name) }.to_bytes() {
        b"thread.allocatedp" => &ALLOCATED_HERE,
        b"thread.deallocatedp" => &FREED_HERE,
        _ => return -1,
    };
    counter.with(|bytes| unsafe { old.cast::<*const u64>().write(bytes.as_ptr()) });
    0
}

extern "C" fn allocated(_block: *const c_void, size: usize) {
    ALLOCATED_HERE.set(ALLOCATED_HERE.get() + size as u64);
    let live = LIVE.fetch_add(size as isize, Ordering::Relaxed) + size as isize;
    PEAK.fetch_max(live, Ordering::Relaxed);
    if size >= TRACED.load(Ordering::Relaxed) {
        eprintln!("+ {size} bytes, {live} in all");
        unsafe { __sanitizer_print_stack_trace() };
    }
}

extern "C" fn freed(block: *const c_void) {
    if !block.is_null() {
        let size = unsafe { __sanitizer_get_allocated_size(block) };
        FREED_HERE.set(FREED_HERE.get() + size as u64);
        LIVE.fetch_sub(size as isize, Ordering::Relaxed);
    }
}

pub fn watch() {
    if let Some(traced) = std::env::var("FORK_FUZZ_TRACE")
        .ok()
        .and_then(|bytes| bytes.parse().ok())
    {
        TRACED.store(traced, Ordering::Relaxed);
    }
    let installed = unsafe { __sanitizer_install_malloc_and_free_hooks(allocated, freed) };
    assert_ne!(0, installed, "the sanitizer takes the hooks");
}

/// The most that was allocated on top of what there was before.
pub fn peak_of<T>(work: impl FnOnce() -> T) -> (T, usize) {
    let before = LIVE.load(Ordering::Relaxed);
    PEAK.store(before, Ordering::Relaxed);
    let output = work();
    let peak = PEAK.load(Ordering::Relaxed);
    (output, usize::try_from(peak - before).unwrap_or(0))
}
