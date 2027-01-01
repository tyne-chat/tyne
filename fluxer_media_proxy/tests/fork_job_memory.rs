// SPDX-License-Identifier: AGPL-3.0-or-later

//! Fork: real jobs stay within the memory they have reserved, also where a file asks for much more
//! than its size or its header suggests, and give up where the budget has no room. The decoders
//! and their libraries decide what a job takes, so a new version of one can fail these.
//!
//! The peak is the process's, so these tests are a program of their own and run one by one.

#![cfg(target_os = "linux")]

use fluxer_media_proxy::{
    image_quality::ImageQuality,
    image_transform::{ImageOptions, ResizeMode},
    media_process::{MediaError, MediaLimits, Trial, TrialJob, TrialOutput},
    output_format::OutputFormat,
};
use std::{
    env, fs,
    path::Path,
    process::Command,
    sync::{Barrier, Mutex, MutexGuard},
    thread,
    time::{Duration, Instant},
};

const MIB: usize = 1 << 20;
/// Production's budget for native jobs.
const BUDGET: usize = 1280 * MIB;
/// What malloc has beyond what the jobs asked for.
const SLACK: usize = 24 * MIB;

static ALONE: Mutex<()> = Mutex::new(());

/// Waits for the other tests, and has the libraries start up before anything is measured.
fn alone() -> MutexGuard<'static, ()> {
    let guard = ALONE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    // Large blocks come fresh from the kernel and go back to it, as with production's jemalloc.
    // Otherwise a buffer that is asked for and hardly used is one that an earlier job has filled.
    unsafe { libc::mallopt(libc::M_MMAP_THRESHOLD, 1 << 20) };
    let warm = TrialJob::Transform(ImageOptions::default());
    let _ = warm.estimate(b"GIF89a\x01\0\x01\0\0\0\0;", &limits(), BUDGET);
    guard
}

fn limits() -> MediaLimits {
    MediaLimits::default_from_config()
}

fn fixture(name: &str) -> Vec<u8> {
    let folder = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fork_job_memory_fixtures");
    fs::read(folder.join(name)).unwrap_or_else(|error| panic!("{name}: {error}"))
}

fn status_bytes(field: &str) -> usize {
    let status = fs::read_to_string("/proc/self/status").expect("procfs is mounted");
    let line = status.lines().find(|line| line.starts_with(field));
    let kib = line.and_then(|line| line.split_whitespace().nth(1)?.parse::<usize>().ok());
    kib.expect("a number of KiB") * 1024
}

/// Runs a job from its own estimate, with how much the process grew while it ran.
fn measured(job: TrialJob, input: &[u8], budget: usize) -> (Trial, usize) {
    let memory = job
        .estimate(input, &limits(), budget)
        .expect("the file is taken");
    // What earlier jobs freed must not serve this one unseen.
    unsafe { libc::malloc_trim(0) };
    fs::write("/proc/self/clear_refs", "5").expect("the peak can be reset");
    let before = status_bytes("VmRSS");
    let trial = job.run(input, &limits(), memory, budget);
    (trial, status_bytes("VmHWM").saturating_sub(before))
}

fn options(width: Option<u32>) -> ImageOptions {
    ImageOptions {
        width,
        format: OutputFormat::WebP,
        quality: ImageQuality::High,
        ..Default::default()
    }
}

fn assert_fits(name: &str, job: TrialJob, input: &[u8]) -> Vec<u8> {
    let (trial, peak) = measured(job, input, BUDGET);
    let reserved = trial.reserved;
    assert!(
        peak <= reserved + SLACK,
        "{name}, {job:?}: used {} MiB and had reserved {} MiB",
        peak / MIB,
        reserved / MIB,
    );
    match trial.output {
        Ok(Ok(TrialOutput::Bytes(bytes))) => bytes,
        Ok(Ok(_)) => Vec::new(),
        Ok(Err(error)) => panic!("{name}, {job:?}: {error:?}"),
        Err(refused) => panic!("{name}, {job:?}: {refused}"),
    }
}

#[test]
fn videos_stay_within_what_they_reserve() {
    let _guard = alone();
    for name in [
        "h264_720p.mp4",
        "h264_8k.mp4",
        "hevc_8k.mp4",
        "hevc_4k_444_10.mp4",
        "vp9_8k.webm",
        "av1_8k.mp4",
        "h264_grows.mpegts",
    ] {
        let input = fixture(name);
        for job in [
            TrialJob::Still(options(Some(240))),
            TrialJob::Still(options(None)),
            TrialJob::Metadata,
            TrialJob::Strip,
        ] {
            assert_fits(name, job, &input);
        }
    }
}

#[test]
fn photos_stay_within_what_they_reserve() {
    let _guard = alone();
    for name in ["heic_420.heic", "heic_444_10.heic", "avif_444_12.avif"] {
        let input = fixture(name);
        for job in [
            TrialJob::Transform(options(Some(240))),
            TrialJob::Transform(options(None)),
            TrialJob::Metadata,
            TrialJob::Strip,
        ] {
            assert_fits(name, job, &input);
        }
    }
    // The formats this library writes itself.
    let drawing = drawing(4000, 3000, "");
    for format in [
        OutputFormat::JPEG,
        OutputFormat::PNG,
        OutputFormat::WebP,
        OutputFormat::GIF,
    ] {
        let made = ImageOptions {
            format,
            ..options(None)
        };
        let input = assert_fits("a drawing", TrialJob::Transform(made), &drawing);
        let cover = ImageOptions {
            height: Some(200),
            resize_mode: ResizeMode::Cover,
            ..options(Some(300))
        };
        for job in [
            TrialJob::Transform(options(Some(240))),
            TrialJob::Transform(options(Some(1600))),
            TrialJob::Transform(cover),
            TrialJob::Metadata,
            TrialJob::Strip,
        ] {
            assert_fits(&format!("{format:?}"), job, &input);
        }
    }
}

/// A picture of one pixel with this as its IPTC data, which a TIFF keeps in most copies.
fn tiff_with(metadata: &[u8]) -> Vec<u8> {
    const BYTE: u16 = 1;
    const SHORT: u16 = 3;
    let pixel = 8 + metadata.len() as u32;
    let entries = [
        (256, SHORT, 1, 1),
        (257, SHORT, 1, 1),
        (258, SHORT, 1, 8),
        (259, SHORT, 1, 1),
        (262, SHORT, 1, 1),
        (273, SHORT + 1, 1, pixel),
        (277, SHORT, 1, 1),
        (279, SHORT, 1, 1),
        (33723, BYTE, metadata.len() as u32, 8),
    ];
    let mut tiff = b"II*\0".to_vec();
    tiff.extend((pixel + 2).to_le_bytes());
    tiff.extend(metadata);
    tiff.extend([128, 0]);
    tiff.extend((entries.len() as u16).to_le_bytes());
    for (tag, kind, count, value) in entries {
        tiff.extend(u16::to_le_bytes(tag));
        tiff.extend(kind.to_le_bytes());
        tiff.extend(u32::to_le_bytes(count));
        tiff.extend(u32::to_le_bytes(value));
    }
    tiff.extend([0; 4]);
    tiff
}

fn jpeg_with(jpeg: &[u8], metadata: &[u8]) -> Vec<u8> {
    let mut output = jpeg[..2].to_vec();
    for part in metadata.chunks(65_000) {
        output.extend([0xFF, 0xE1]);
        output.extend((part.len() as u16 + 31).to_be_bytes());
        output.extend(b"http://ns.adobe.com/xap/1.0/\0");
        output.extend(part);
    }
    output.extend(&jpeg[2..]);
    output
}

#[test]
fn metadata_counts_too() {
    let _guard = alone();
    let jobs = [
        TrialJob::Transform(options(Some(240))),
        TrialJob::Metadata,
        TrialJob::Strip,
    ];
    let made = ImageOptions {
        format: OutputFormat::JPEG,
        ..options(None)
    };
    let drawing = drawing(400, 300, "");
    let jpeg = assert_fits("a drawing", TrialJob::Transform(made), &drawing);
    // The size of it is not in the file, and nothing decompresses it: that would fail these.
    let compressed = fixture("jxl_compressed.jxl");
    for job in jobs {
        assert_fits("compressed", job, &compressed);
    }
    let metadata = vec![b'x'; 20 * MIB];
    for (name, input) in [
        ("jpeg", jpeg_with(&jpeg, &metadata)),
        ("tiff", tiff_with(&metadata)),
    ] {
        for job in jobs {
            assert_fits(name, job, &input);
        }
    }

    // With more, a picture is not even opened. It can still be sent, where that takes no decoder.
    let input = jpeg_with(&jpeg, &metadata.repeat(2));
    for job in &jobs[..2] {
        assert!(matches!(
            job.estimate(&input, &limits(), BUDGET),
            Err(MediaError::TooLargeToProcess)
        ));
    }
    assert_fits("a jpeg with too much", TrialJob::Strip, &input);
}

/// A file whose header says 4:2:0 in 8 bits around a picture in 4:4:4 with 10 or 12.
fn with_false_configuration(name: &str) -> Vec<u8> {
    let mut input = fixture(name);
    let configuration = |kind: &[u8; 4]| {
        let position = input.windows(4).position(|window| window == kind);
        position.map(|position| position + 4)
    };
    if let Some(hevc) = configuration(b"hvcC") {
        input[hevc + 16..hevc + 19].copy_from_slice(&[0xFD, 0xF8, 0xF8]);
    }
    if let Some(av1) = input
        .windows(4)
        .position(|window| window == b"av1C")
        .map(|position| position + 4)
    {
        input[av1 + 2] = 0x0C;
    }
    input
}

#[test]
fn a_photo_counts_as_what_its_picture_says() {
    let _guard = alone();
    for name in ["heic_444_10.heic", "avif_444_12.avif"] {
        let honest = TrialJob::Metadata.estimate(&fixture(name), &limits(), BUDGET);
        let input = with_false_configuration(name);
        assert_ne!(fixture(name), input);
        let (trial, peak) = measured(TrialJob::Metadata, &input, BUDGET);
        assert_eq!(honest.unwrap().reserved, trial.estimated.reserved, "{name}");
        assert!(peak <= trial.reserved + SLACK, "{name}: {} MiB", peak / MIB);
    }
}

/// The width and height in the box that describes the video.
fn with_declared_size(input: &[u8], entry: &[u8; 4], width: u16, height: u16) -> Vec<u8> {
    let mut input = input.to_vec();
    let entry = input
        .windows(4)
        .rposition(|window| window == entry)
        .expect("a sample entry");
    input[entry + 28..entry + 30].copy_from_slice(&width.to_be_bytes());
    input[entry + 30..entry + 32].copy_from_slice(&height.to_be_bytes());
    input
}

#[test]
fn a_video_larger_than_it_says_has_to_ask() {
    let _guard = alone();
    for (name, entry) in [("h264_8k.mp4", b"avc1"), ("hevc_8k.mp4", b"hvc1")] {
        let input = with_declared_size(&fixture(name), entry, 64, 64);
        for job in [TrialJob::Still(options(Some(240))), TrialJob::Metadata] {
            let (trial, peak) = measured(job, &input, BUDGET);
            assert!(
                peak <= trial.reserved + SLACK,
                "{name}: {} MiB of {} MiB",
                peak / MIB,
                trial.reserved / MIB
            );
        }
    }
}

#[test]
fn what_probing_a_video_takes_counts_as_it_is_coded() {
    let _guard = alone();
    for name in [
        "h264_cropped.mp4",
        "h264_cropped.mpegts",
        "hevc_cropped.mpegts",
        "h264_missing.mpegts",
    ] {
        let input = fixture(name);
        for job in [
            TrialJob::Still(options(Some(240))),
            TrialJob::Metadata,
            TrialJob::Strip,
        ] {
            assert_fits(name, job, &input);
            let small = 90 * MIB;
            let (trial, peak) = measured(job, &input, small);
            assert!(
                peak <= small,
                "{name} {job:?}: {} MiB although it had {}, refused {:?}",
                peak / MIB,
                small / MIB,
                trial.output.err()
            );
        }
    }
}

/// Starts the test program again for one test, with production's allocator, which these tests run
/// without. True in that second run, which is the one to measure in.
fn with_jemalloc(test: &str) -> bool {
    const AGAIN: &str = "FORK_TEST_WITH_JEMALLOC";
    if env::var_os(AGAIN).is_some() {
        let loaded = fs::read_to_string("/proc/self/maps").expect("procfs is mounted");
        assert!(
            loaded.contains("libjemalloc"),
            "libjemalloc2 is not installed"
        );
        return true;
    }
    let _guard = alone();
    let output = Command::new(env::current_exe().expect("a test program"))
        .args(["--exact", test, "--nocapture"])
        .env(AGAIN, "1")
        .env("LD_PRELOAD", "libjemalloc.so.2")
        // Longer than the test takes, so that nothing goes back by itself.
        .env("MALLOC_CONF", "dirty_decay_ms:600000,muzzy_decay_ms:600000")
        .output()
        .expect("the test starts again");
    let said = String::from_utf8_lossy(&output.stderr);
    assert!(output.status.success(), "{said}");
    false
}

/// jemalloc keeps what a job has freed, in the arena of its thread.
#[test]
fn ended_jobs_leave_little_with_the_allocator() {
    if !with_jemalloc("ended_jobs_leave_little_with_the_allocator") {
        return;
    }
    let _guard = alone();
    let input = fixture("h264_missing.mpegts");
    let before = status_bytes("VmRSS");
    let threads = 8;
    // None ends before the last has run, or the next one would get its arena.
    let (kept, ended) = (Mutex::new(Vec::new()), Barrier::new(threads));
    thread::scope(|scope| {
        for _ in 0..threads {
            scope.spawn(|| {
                {
                    let mut kept = kept.lock().expect("no thread panics");
                    measured(TrialJob::Strip, &input, BUDGET);
                    kept.push(status_bytes("VmRSS").saturating_sub(before) / MIB);
                }
                ended.wait();
            });
        }
    });
    let kept = kept.into_inner().expect("no thread panics");
    assert!(
        kept.iter().all(|mib| *mib <= (64 * MIB + SLACK) / MIB),
        "MiB left after each job: {kept:?}"
    );
}

#[test]
fn songs_stay_within_what_they_reserve() {
    let _guard = alone();
    for name in [
        "song_aac.m4a",
        "song_alac.m4a",
        "song_flac.flac",
        "song_mp3.mp3",
        "song_opus.ogg",
        "song_vorbis.ogg",
    ] {
        let input = fixture(name);
        for job in [
            TrialJob::Extras,
            TrialJob::Duration,
            TrialJob::Metadata,
            TrialJob::Strip,
        ] {
            assert_fits(name, job, &input);
        }
    }
}

/// A song that says its frames have sixteen million samples. Its decoder makes room for them before
/// it has read one.
fn song_of_long_frames() -> Vec<u8> {
    let mut input = fixture("song_alac.m4a");
    let settings = input
        .windows(4)
        .rposition(|window| window == b"alac")
        .expect("the decoder's settings");
    let frame_length = &mut input[settings + 8..settings + 12];
    assert_eq!(frame_length, 4096_u32.to_be_bytes());
    frame_length.copy_from_slice(&(1_u32 << 24).to_be_bytes());
    input
}

/// Mu-law in Matroska, all of it in one packet, which is decoded into twice its size.
fn song_of_one_packet(samples: usize) -> Vec<u8> {
    fn element(id: u32, body: &[u8]) -> Vec<u8> {
        let id = id.to_be_bytes();
        let length = (1_u64 << 56) | body.len() as u64;
        let written = id.iter().position(|byte| *byte != 0).expect("an id");
        [&id[written..], &length.to_be_bytes(), body].concat()
    }
    let sound = [
        element(0xB5, &8000_f64.to_be_bytes()),
        element(0x9F, &[1]),
        element(0x6264, &[8]),
    ];
    // WAVEFORMATEX: mu-law, one channel, 8000 samples and as many bytes a second, one byte each.
    let format = [
        7, 0, 1, 0, 0x40, 0x1F, 0, 0, 0x40, 0x1F, 0, 0, 1, 0, 8, 0, 0, 0,
    ];
    let track = [
        element(0xD7, &[1]),
        element(0x73C5, &[1]),
        element(0x83, &[2]),
        element(0x86, b"A_MS/ACM"),
        element(0x63A2, &format),
        element(0xE1, &sound.concat()),
    ];
    let mut block = vec![0x81, 0, 0, 0x80];
    block.resize(block.len() + samples, 0xFF);
    let cluster = [element(0xE7, &[0]), element(0xA3, &block)];
    let segment = [
        element(0x1549_A966, &element(0x2A_D7B1, &[0x0F, 0x42, 0x40])),
        element(0x1654_AE6B, &element(0xAE, &track.concat())),
        element(0x1F43_B675, &cluster.concat()),
    ];
    let header = element(0x1A45_DFA3, &element(0x4282, b"matroska"));
    [header, element(0x1853_8067, &segment.concat())].concat()
}

/// No estimate knows this from the start of a file. A job finds out at the moment FFmpeg asks for
/// the memory, and that is before it has it.
#[test]
fn ffmpeg_asks_before_it_gets_its_memory() {
    if !with_jemalloc("ffmpeg_asks_before_it_gets_its_memory") {
        return;
    }
    let _guard = alone();
    let packet = song_of_one_packet(80 * MIB);
    let frames = song_of_long_frames();
    for (input, job, least) in [
        (&packet, TrialJob::Extras, 200),
        (&packet, TrialJob::Duration, 200),
        (&packet, TrialJob::Strip, 100),
        (&frames, TrialJob::Extras, 20),
        (&frames, TrialJob::Duration, 20),
    ] {
        let (trial, peak) = measured(job, input, BUDGET);
        assert!(matches!(trial.output, Ok(Ok(_))), "{job:?} ends well");
        assert!(peak > least * MIB, "{job:?}: only {} MiB", peak / MIB);
        assert!(
            peak <= trial.reserved + SLACK,
            "{job:?}: used {} MiB and had reserved {} MiB",
            peak / MIB,
            trial.reserved / MIB
        );
        let small = trial.estimated.reserved + 10 * MIB;
        let (trial, peak) = measured(job, input, small);
        assert!(trial.output.is_err(), "{job:?} does not fit");
        assert!(
            peak <= small,
            "{job:?}: {} MiB although it had {}",
            peak / MIB,
            small / MIB
        );
    }
}

#[test]
fn a_video_whose_streams_show_late_counts_too() {
    let _guard = alone();
    for job in [TrialJob::Strip, TrialJob::Extras] {
        assert_fits("h264_8k.flv", job, &fixture("h264_8k.flv"));
    }
}

/// The boxes with a count in them that libheif or FFmpeg's demuxer knows.
const TABLES: [&[u8; 4]; 32] = [
    b"stts", b"ctts", b"stsc", b"stsz", b"stz2", b"stco", b"co64", b"stss", b"stps", b"sdtp",
    b"stsd", b"sbgp", b"sgpd", b"saiz", b"saio", b"senc", b"elst", b"trun", b"sidx", b"iloc",
    b"iinf", b"ipma", b"iref", b"icef", b"cpat", b"cmpd", b"splz", b"snuc", b"pclr", b"cmap",
    b"keys", b"grpl",
];

/// Where one can be. Both look for it in more places than it belongs in.
const PARENTS: [&[&[u8; 4]]; 5] = [
    &[],
    &[b"moov"],
    &[b"stbl", b"minf", b"mdia", b"trak", b"moov"],
    &[b"traf", b"moof"],
    &[b"iprp", b"meta"],
];

/// A table that says it is long and has nothing in it, after `before` bytes of other fields, in the
/// boxes around it.
fn false_table(
    kind: &[u8; 4],
    flags: u8,
    before: usize,
    count: u32,
    parents: &[&[u8; 4]],
) -> Vec<u8> {
    let boxed = |kind: &[u8; 4], body: &[u8]| {
        let size = body.len() as u32 + 8;
        [&size.to_be_bytes()[..], kind, body].concat()
    };
    let zeros = [0; 16];
    let body = [
        &[0, 0, 0, flags],
        &zeros[..before],
        &count.to_be_bytes(),
        &zeros,
    ]
    .concat();
    parents.iter().fold(boxed(kind, &body), |inner, parent| {
        let version: &[u8] = if *parent == b"meta" { &[0; 4] } else { &[] };
        boxed(parent, &[version, &inner].concat())
    })
}

/// A library that makes room for a table by the count in front of it does so for any small file, and
/// while a file is only looked at, no job has reserved anything.
#[test]
fn a_table_that_only_says_it_is_long_takes_nothing() {
    unsafe extern "C" {
        fn av_log_set_level(level: libc::c_int);
    }
    let _guard = alone();
    // FFmpeg has something to say about each of these thousands of files.
    const SILENT: libc::c_int = -8;
    unsafe { av_log_set_level(SILENT) };
    let small = Some(64);
    let pictures = [
        TrialJob::Transform(options(small)),
        TrialJob::Metadata,
        TrialJob::Strip,
        TrialJob::AnimatedAvif,
    ];
    let videos = [
        TrialJob::Still(options(small)),
        TrialJob::Metadata,
        TrialJob::Strip,
        TrialJob::Extras,
    ];
    let folder =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("src/media_process/fork_animated_avif_fixtures");
    let picture = |name: &str| fs::read(folder.join(name)).expect("a fixture");
    for (name, file, jobs) in [
        ("a still", picture("still.avif"), pictures),
        ("an animation", picture("ffmpeg_muxer.avif"), pictures),
        ("a song", fixture("song_alac.m4a"), videos),
    ] {
        for kind in TABLES {
            for parents in PARENTS {
                for (flags, before) in [(0, 0), (0, 1), (0, 4), (0, 8), (1, 8), (1, 9)] {
                    // Below libheif's limit for a sequence, and above every other.
                    for count in [1 << 24, u32::MAX] {
                        let table = false_table(kind, flags, before, count, parents);
                        let input = [&file[..], &table].concat();
                        let says = || {
                            let kind = kind.escape_ascii();
                            format!(
                                "{name}, {kind} of {count} after {before}, in {}",
                                parents.len()
                            )
                        };
                        for job in jobs {
                            held(&says, job, &input);
                        }
                    }
                }
            }
        }
    }
}

/// The look at a file stays small, and the job in its reservation.
fn held(says: &impl Fn() -> String, job: TrialJob, input: &[u8]) {
    const LOOK: usize = 8 * MIB;
    fs::write("/proc/self/clear_refs", "5").expect("the peak can be reset");
    let before = status_bytes("VmRSS");
    let grown = || status_bytes("VmHWM").saturating_sub(before);
    let estimate = job.estimate(input, &limits(), BUDGET);
    assert!(
        grown() <= LOOK,
        "{}: {} MiB to look at it for {job:?}",
        says(),
        grown() / MIB
    );
    let Ok(memory) = estimate else {
        return;
    };
    let reserved = job.run(input, &limits(), memory, BUDGET).reserved;
    assert!(
        grown() <= reserved + SLACK,
        "{}, {job:?}: {} MiB of {} MiB",
        says(),
        grown() / MIB,
        reserved / MIB
    );
}

#[test]
fn without_room_a_job_stops_early_and_says_what_it_needs() {
    let _guard = alone();
    let input = fixture("h264_8k.mp4");
    let job = TrialJob::Still(options(Some(240)));
    let small = 100 * MIB;
    let (trial, peak) = measured(job, &input, small);
    let refused = trial.output.err().expect("8K does not fit in 100 MiB");
    assert!(peak <= small, "used {} MiB", peak / MIB);
    assert!(refused.total > small);
    assert!(matches!(
        refused.error(small),
        MediaError::TooLargeToProcess
    ));
    assert!(matches!(
        refused.error(BUDGET),
        MediaError::AllocationFailed
    ));

    // With that much to begin with it gets further, and in a few rounds to the end.
    let mut memory = trial.estimated.again(refused, BUDGET);
    let mut rounds = 0;
    loop {
        rounds += 1;
        match job.run(&input, &limits(), memory, memory.reserved).output {
            Ok(output) => {
                assert!(matches!(output, Ok(TrialOutput::Bytes(_))));
                break;
            }
            Err(refused) => {
                assert!(refused.total > memory.reserved);
                memory = memory.again(refused, BUDGET);
            }
        }
    }
    assert!(rounds <= 3, "{rounds} rounds");
}

fn drawing(width: u32, height: u32, content: &str) -> Vec<u8> {
    format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="{width}" height="{height}"><rect width="100%" height="100%" fill="teal"/><circle cx="50%" cy="50%" r="25%" fill="orange"/>{content}</svg>"#
    )
    .into_bytes()
}

#[test]
fn an_svg_is_drawn_outside_the_process() {
    let _guard = alone();
    let small = ImageOptions {
        format: OutputFormat::PNG,
        ..options(Some(240))
    };
    let png = assert_fits(
        "a drawing",
        TrialJob::Transform(small),
        &drawing(4000, 3000, ""),
    );
    assert_eq!(&png[16..24], &[0, 0, 0, 240, 0, 0, 0, 180]);

    // Each group is a surface of the size drawn, and twelve of 4000 by 4000 need 768 MiB.
    let groups = format!(
        r#"{}<rect width="4000" height="4000"/>{}"#,
        r#"<g opacity="0.9">"#.repeat(12),
        "</g>".repeat(12)
    );
    let input = drawing(4000, 4000, &groups);
    assert_fits("groups", TrialJob::Transform(small), &input);
    let started = Instant::now();
    let (trial, peak) = measured(TrialJob::Transform(options(None)), &input, usize::MAX);
    assert!(
        matches!(trial.output, Ok(Err(_))),
        "the child has no room for it"
    );
    assert!(peak <= 64 * MIB, "{} MiB of it here", peak / MIB);
    assert!(started.elapsed() < Duration::from_secs(14));
}
