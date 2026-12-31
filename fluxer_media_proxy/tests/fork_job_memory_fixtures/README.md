# Fixtures of `tests/fork_job_memory.rs`

Large pictures in small files: a few frames of plain grey. `make.sh FOLDER` writes them again
(FFmpeg with x264, x265, libvpx and libaom, and libheif's `heif-enc`). They are also the first
inputs of the fuzz targets `fork_job_memory` and `fork_strip` in `fuzz/`.
