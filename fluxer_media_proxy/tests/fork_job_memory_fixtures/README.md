# Fixtures of `tests/fork_job_memory.rs`

Large pictures in small files: a few frames of plain grey, and a small one with a lot of
metadata. And a fifth of a second of sound in each format. `make.sh FOLDER` writes them again (FFmpeg
with x264, x265, libvpx, libaom, LAME, Opus and Vorbis, libheif's `heif-enc`, libjxl's `cjxl`, and
`brotli`). They are also the first inputs of the fuzz targets `fork_job_memory` and `fork_strip` in
`fuzz/`.
