# Fuzz targets

Upstream's three targets (`parsers`, `signing_external_path`, `thumbhash`) test Rust alone and run
with `cargo fuzz`. The fork's two run the native code too (FFmpeg, libvips, libheif), with the
address sanitizer:

| Target | What must hold for any file |
|---|---|
| `fork_job_memory` | No job (metadata, a still, a resized image, a strip, a song's cover and waveform, a duration, an animated AVIF made a WebP) allocates more than was reserved for it, and one that is refused needed more than there was. |
| `fork_strip` | Metadata put into an image is gone from its stripped copy, and stripping the copy changes nothing. |

```bash
fluxer_media_proxy/fuzz/fork_fuzz.sh 60                     # both, a minute each
fluxer_media_proxy/fuzz/fork_fuzz.sh 600 fork_job_memory    # one, for ten minutes
```

Run it where the media proxy's tests run (the dev container), with a memory limit around it. It uses
the pinned stable compiler, so it needs neither `cargo fuzz` nor a nightly one, and builds into the
workspace's target folder under other flags: give it a `CARGO_TARGET_DIR` of its own, or the next
ordinary build starts over. It starts from the fixtures of the tests; the first byte of an input picks
the job, the rest is the file. What it learned stays in `corpus/`, untracked.

## When it finds something

The input is in `artifacts/<target>/`, and the end of the output says what went wrong. Run it alone
with the binary the script built (`release/<target> <file>`), and with
`FORK_FUZZ_TRACE=50000000` to see where every allocation of 50 MB or more is made.

- **`used N MiB of M MiB`**: the estimate misses something the file declares. Count it before the file
  is opened (`fork_container_tables.rs`, `fork_image_memory.rs`, `fork_heif_coding.rs`) or claim it
  while decoding (`src/native_shim/fork_job_memory.c`). Do not raise the slack.
- **`the metadata is still there`** or **`stripping again changes it`**: a stripper copies something
  it does not understand.
- A crash inside FFmpeg, libvips or libheif is a security issue: `.github/SECURITY.md`.

Every fix gets a unit test with the smallest input that shows it, since the corpus is not kept.

## What it does not see

- The sanitizer counts what is allocated, not what is resident, and its allocator is not the one
  production uses. How close the estimates are to the memory of a real process is measured with
  `examples/fork_native_memory.rs`.
- Inputs stay below 64 KiB, so that only compressed metadata can be large. Large files are covered by
  `tests/fork_job_memory.rs`.
- SVGs are drawn in a process of their own (`src/native_shim/fork_svg.c`), whose memory is limited by
  the kernel; `fork_job_memory` leaves them out.
- `fork_strip` looks for the metadata it added, in the places programs use: Exif in JPEG and JPEG XL,
  text in PNG, a comment in GIF, XMP in WebP. For HEIF, AVIF and TIFF it is that of the fixtures.
