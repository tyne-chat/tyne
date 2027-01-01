#!/bin/bash
# Fork: builds the fork's fuzz targets with the stable compiler and runs them (README.md).
#
#   fuzz/fork_fuzz.sh [SECONDS] [TARGET...]      60 seconds and all of them by default
#
# Needs clang and the packages the media proxy is built with. What it finds is in
# fuzz/artifacts/TARGET/, what it learned in fuzz/corpus/TARGET/, both untracked.
set -euo pipefail
cd "$(dirname "$0")"
seconds="${1:-60}"
shift || true
targets=("$@")
[ "${#targets[@]}" -gt 0 ] || targets=(fork_job_memory fork_strip)

triple="$(rustc -vV | sed -n 's/^host: //p')"
# What `cargo fuzz` sets on a nightly compiler. RUSTC_BOOTSTRAP lets the stable one take `-Z`.
export RUSTC_BOOTSTRAP=1
export RUSTFLAGS="-Zsanitizer=address -Cpasses=sancov-module -Cllvm-args=-sanitizer-coverage-level=4 \
-Cllvm-args=-sanitizer-coverage-inline-8bit-counters -Cllvm-args=-sanitizer-coverage-pc-table \
-Cllvm-args=-sanitizer-coverage-trace-compares --cfg fuzzing -Cdebug-assertions -Ccodegen-units=1"
export CC="${CC:-clang}" CFLAGS="-fsanitize=address,fuzzer-no-link -g -O1"
cargo build --release --locked --target "$triple" $(printf -- '--bin %s ' "${targets[@]}")
built="$(cargo metadata --format-version 1 --no-deps | sed -n 's/.*"target_directory":"\([^"]*\)".*/\1/p')/$triple/release"

# The first byte of an input picks the job, so every fixture is there once for each.
seeds="$(mktemp -d)"
trap 'rm -rf "$seeds"' EXIT
for file in ../tests/fork_job_memory_fixtures/*.* ../src/media_process/fork_animated_avif_fixtures/*.avif \
    ../src/server/routes/fork_emoji_batch_fixtures/*.gif; do
    case "$file" in *.md | *.sh) continue ;; esac
    for job in 0 1 2 3 4 5 6 7 8 9 a; do
        { printf "\\x0$job"; cat "$file"; } > "$seeds/$(basename "$file").$job"
    done
done

# libvips keeps types and operations for good, which is no leak worth reporting.
export ASAN_OPTIONS="detect_leaks=0:allocator_may_return_null=1:detect_odr_violation=0:${ASAN_OPTIONS:-}"
export VIPS_CONCURRENCY=1 VIPS_WARNING=0
for target in "${targets[@]}"; do
    mkdir -p "corpus/$target" "artifacts/$target"
    "$built/$target" "corpus/$target" "$seeds" \
        -max_total_time="$seconds" -timeout=60 -rss_limit_mb=4096 -malloc_limit_mb=1536 -max_len=65536 \
        -len_control=0 -print_final_stats=1 -close_fd_mask="${FUZZ_CLOSE_FD_MASK:-0}" \
        -artifact_prefix="artifacts/$target/"
done
