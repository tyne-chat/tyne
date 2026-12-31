// SPDX-License-Identifier: AGPL-3.0-or-later

//! What is allocated at any moment, by every library and thread, as the sanitizer sees it. With
//! `FORK_FUZZ_TRACE=<bytes>` every allocation of that size or more is printed, with where it is
//! made.

use std::{
    ffi::{c_int, c_void},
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

extern "C" fn allocated(_block: *const c_void, size: usize) {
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
