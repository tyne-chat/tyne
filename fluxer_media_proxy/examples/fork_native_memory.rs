// SPDX-License-Identifier: AGPL-3.0-or-later

//! Fork: measures what one native job really uses against what it reserves. One job per process,
//! since the peak is the process's. Linux only. Production runs under jemalloc, so measure with it:
//!
//! `LD_PRELOAD=libjemalloc.so.2 VIPS_CONCURRENCY=1 cargo run --release -p fluxer-media-proxy \
//!     --example fork_native_memory -- JOB FILE [WIDTH [HEIGHT]]`
//!
//! `JOB` is one of `still`, `metadata`, `image`, `animated`, `strip`, `extras`, `duration` and
//! `animated-avif`.
//!
//! Prints one JSON line: `estimate` is what the job reserves before it starts, `looked_ms` how long
//! it took to find that out, `reserved` what it had in the end, `peak` the growth of resident memory over what the process held before the job,
//! which is its input too, in bytes. `BUDGET_MIB` sets the budget it may grow within.

use fluxer_media_proxy::{
    constants::AssetExtension,
    image_quality::ImageQuality,
    image_transform::{AnimationLimits, AnimationMode, ImageOptions, ResizeMode},
    media_process::{self, MediaLimits, Trial, TrialJob, TrialOutput},
    nsfw::NSFWClient,
    output_format::OutputFormat,
};
use std::{
    hash::{DefaultHasher, Hash, Hasher},
    time::Instant,
};

fn status_bytes(field: &str) -> usize {
    let status = std::fs::read_to_string("/proc/self/status").expect("procfs is mounted");
    let line = status
        .lines()
        .find(|line| line.starts_with(field))
        .expect("the field is there");
    let kib: usize = line
        .split_whitespace()
        .nth(1)
        .and_then(|value| value.parse().ok())
        .expect("a number of KiB");
    kib * 1024
}

fn finished(output: TrialOutput) -> Result<Vec<u8>, String> {
    let metadata = match output {
        TrialOutput::Bytes(bytes) => return Ok(bytes),
        TrialOutput::File(file) => {
            return std::fs::read(file.path()).map_err(|error| error.to_string());
        }
        TrialOutput::Extras(extras) => {
            let cover = extras.cover.map(|cover| cover.bytes);
            return Ok([extras.waveform, cover]
                .into_iter()
                .flatten()
                .flatten()
                .collect());
        }
        TrialOutput::Duration(seconds) => return Ok(format!("{seconds:?}").into_bytes()),
        TrialOutput::Metadata(metadata) => metadata,
    };
    let metrics = fluxer_media_proxy::metrics::Metrics::new();
    let classifier =
        NSFWClient::new("", 0.5, metrics.nsfw()).map_err(|error| format!("{error:?}"))?;
    tokio::runtime::Runtime::new()
        .expect("a runtime starts")
        .block_on(media_process::finish_metadata(metadata, &classifier))
        .map(String::into_bytes)
        .map_err(|error| format!("{error:?}"))
}

fn main() -> anyhow::Result<()> {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    let [job, file, sizes @ ..] = arguments.as_slice() else {
        anyhow::bail!(
            "usage: fork_native_memory <still|metadata|image|animated|strip|extras|duration|animated-avif> FILE [WIDTH [HEIGHT]]"
        );
    };
    let size = |index: usize| sizes.get(index).and_then(|value| value.parse::<u32>().ok());
    let limits = MediaLimits::default_from_config();
    let input = std::fs::read(file)?;
    let options = ImageOptions {
        width: size(0),
        height: size(1),
        format: std::env::var("FORMAT")
            .ok()
            .and_then(|format| AssetExtension::parse(&format))
            .and_then(OutputFormat::from_source_extension)
            .unwrap_or(OutputFormat::WebP),
        quality: std::env::var("QUALITY").map_or(ImageQuality::High, |quality| {
            ImageQuality::parse_lenient(&quality)
        }),
        animation: AnimationMode::new(job == "animated", AnimationLimits::new(1000, 60_000)?),
        resize_mode: if std::env::var("FIT").is_ok_and(|fit| fit == "cover") {
            ResizeMode::Cover
        } else {
            ResizeMode::Fit
        },
        ..Default::default()
    };
    // The libraries' own start-up is not part of a job.
    let _ = media_process::image_transform_cost(b"GIF89a\x01\0\x01\0\0\0\0;", &options, &limits);
    let capacity = std::env::var("BUDGET_MIB")
        .ok()
        .and_then(|budget| budget.parse::<usize>().ok())
        .map_or(limits.native_memory_budget_bytes(), |budget| budget << 20);
    let trial = match job.as_str() {
        "still" => TrialJob::Still(options),
        "metadata" => TrialJob::Metadata,
        "strip" => TrialJob::Strip,
        "extras" => TrialJob::Extras,
        "duration" => TrialJob::Duration,
        "animated-avif" => TrialJob::AnimatedAvif,
        _ => TrialJob::Transform(options),
    };
    let looked = Instant::now();
    let estimate = trial.estimate(&input, &limits, capacity);
    let looked_ms = looked.elapsed().as_millis();
    let memory = match estimate {
        Ok(memory) => memory,
        Err(error) => {
            println!(
                "{}",
                serde_json::json!({
                    "file": file, "job": job, "size": sizes, "input": input.len(),
                    "estimate": 0, "looked_ms": looked_ms, "peak": 0, "error": format!("{error:?}"),
                })
            );
            return Ok(());
        }
    };
    std::fs::write("/proc/self/clear_refs", "5")?;
    let before = status_bytes("VmRSS");
    let Trial {
        reserved, output, ..
    } = trial.run(&input, &limits, memory, capacity);
    let peak = status_bytes("VmHWM").saturating_sub(before);
    let output = match output {
        Ok(output) => output
            .map_err(|error| format!("{error:?}"))
            .and_then(finished),
        Err(refused) => Err(format!("refused at {} MiB", refused.total >> 20)),
    };
    if let (Ok(bytes), Ok(path)) = (&output, std::env::var("OUT")) {
        std::fs::write(path, bytes)?;
    }
    let mut hasher = DefaultHasher::new();
    if let Ok(bytes) = &output {
        bytes.hash(&mut hasher);
    }
    println!(
        "{}",
        serde_json::json!({
            "file": file,
            "job": job,
            "size": sizes,
            "input": input.len(),
            "estimate": memory.reserved,
            "looked_ms": looked_ms,
            "reserved": reserved,
            "peak": peak,
            "error": output.as_ref().err(),
            "output": output.as_ref().map(Vec::len).unwrap_or(0),
            "hash": format!("{:016x}", hasher.finish()),
        })
    );
    Ok(())
}
