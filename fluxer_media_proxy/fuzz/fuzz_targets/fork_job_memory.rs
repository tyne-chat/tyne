#![no_main]
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Fork: no file makes a job use more memory than it has reserved, in the end. The first byte
//! picks the job and the rest is the file. How it is run: `fuzz/README.md`.

#[path = "fork_support/mod.rs"]
mod fork_support;

use fluxer_media_proxy::{
    image_quality::ImageQuality,
    image_transform::{AnimationLimits, AnimationMode, ImageOptions, ResizeMode},
    media_process::{MediaLimits, TrialJob},
    output_format::OutputFormat,
};
use fork_support::{heap, media};
use libfuzzer_sys::{Corpus, fuzz_mutator, fuzz_target};

const MIB: usize = 1 << 20;
/// Small, so that a job is soon refused and a fuzzer gets on.
const BUDGET: usize = 256 * MIB;
/// Codec tables and buffers of other threads, which every estimate has room for in practice.
const SLACK: usize = 16 * MIB;

fn job(choice: u8) -> TrialJob {
    let format = if choice & 0x10 == 0 {
        OutputFormat::WebP
    } else {
        OutputFormat::PNG
    };
    let options = |width: Option<u32>, height: Option<u32>, animated: bool| ImageOptions {
        width,
        height,
        format,
        quality: ImageQuality::High,
        animation: AnimationMode::new(
            animated,
            AnimationLimits::new(1000, 60_000).expect("valid limits"),
        ),
        resize_mode: if height.is_some() {
            ResizeMode::Cover
        } else {
            ResizeMode::Fit
        },
        ..Default::default()
    };
    match choice & 15 {
        0 => TrialJob::Metadata,
        1 => TrialJob::Strip,
        2 => TrialJob::Still(options(Some(240), None, false)),
        3 => TrialJob::Still(options(None, None, false)),
        4 => TrialJob::Transform(options(Some(240), None, false)),
        5 => TrialJob::Transform(options(Some(300), Some(200), false)),
        6 => TrialJob::Transform(options(None, None, false)),
        8 => TrialJob::Extras,
        9 => TrialJob::Duration,
        10 => TrialJob::AnimatedAvif,
        _ => TrialJob::Transform(options(Some(160), None, true)),
    }
}

fuzz_target!(init: heap::watch(), |data: &[u8]| -> Corpus {
    let Some((&choice, input)) = data.split_first() else {
        return Corpus::Reject;
    };
    // An SVG is drawn in a child that the kernel holds to its limit.
    if media::is_svg(input) {
        return Corpus::Reject;
    }
    let limits = MediaLimits::default_from_config();
    let job = job(choice);
    let (estimate, probing) = heap::peak_of(|| job.estimate(input, &limits, BUDGET));
    assert!(
        probing <= 64 * MIB + 4 * input.len(),
        "{job:?}: {} MiB only to look at the file",
        probing / MIB
    );
    let Ok(memory) = estimate else {
        return Corpus::Keep;
    };
    let (trial, peak) = heap::peak_of(|| job.run(input, &limits, memory, BUDGET));
    let reserved = trial.reserved;
    let over = peak > reserved + SLACK;
    let refused = trial.output.as_ref().err();
    assert!(
        !over || reserved == 0,
        "{job:?} used {} MiB of {} MiB, estimated {} MiB, refused {refused:?}",
        peak / MIB,
        reserved / MIB,
        memory.reserved / MIB,
    );
    if let Err(refused) = trial.output {
        assert!(refused.total > BUDGET, "refused although there was room");
    }
    Corpus::Keep
});

fuzz_mutator!(|data: &mut [u8], size: usize, max_size: usize, seed: u32| {
    media::mutate(data, size, max_size, seed)
});
