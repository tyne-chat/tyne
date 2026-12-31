// SPDX-License-Identifier: AGPL-3.0-or-later

#pragma once

#include <libavcodec/avcodec.h>
#include <libavformat/avformat.h>
#include <stddef.h>

// Fork: the memory one native job may use, and what happens when its media asks for more. The
// design is in `media_process/fork_job_memory.rs`, which begins and ends a job.

struct fluxer_fork_job_memory {
    // What the job has reserved for its own work, in bytes; its input is not part of it.
    size_t reserved;
    // What it was estimated to need before it began, and before it had to begin again with more.
    size_t estimated;
    // The share of that which decoded frames and output must leave alone.
    size_t fixed;
    // What one pixel of a frame scaled for output costs until the output is written.
    size_t output_bytes_per_pixel;
    // Asks to raise the reservation to `total`; 0 when that was granted.
    int (*grow)(void *opaque, size_t total);
    void *opaque;
};

// Both on the job's own thread, around all of its native work.
void fluxer_fork_job_memory_begin(const struct fluxer_fork_job_memory *job);
// The reservation the job was refused, or 0. After a refusal its result must not be used.
size_t fluxer_fork_job_memory_end(void);

// The hooks in the decoding code. Each does nothing outside a job.
void fluxer_fork_job_memory_decoder(AVCodecContext *decoder);
// Before `avformat_find_stream_info`, with its options for each stream. 0, or an AVERROR.
int fluxer_fork_job_memory_probe(const AVFormatContext *format, AVDictionary **options);
int fluxer_fork_job_memory_output(int width, int height);
enum fluxer_fork_kept { FLUXER_FORK_KEPT_FRAMES, FLUXER_FORK_KEPT_ALPHA, FLUXER_FORK_KEPT_KINDS };
int fluxer_fork_job_memory_keep(
    enum fluxer_fork_kept kind,
    int kept,
    int capacity,
    size_t frame_bytes);
int fluxer_fork_job_memory_over(void);


// For work of its own kind inside a job: `bytes` on top of the estimate, 0 when granted. The job
// may be asked for on another thread while its own waits. Without a job (NULL) there is no limit.
struct fluxer_fork_job;
struct fluxer_fork_job *fluxer_fork_job_memory_current(void);
int fluxer_fork_job_memory_more(struct fluxer_fork_job *job, size_t bytes);
long long fluxer_fork_job_memory_age_ms(const struct fluxer_fork_job *job);

// Bytes this thread holds from malloc where jemalloc is loaded (production), -1 where it is not.
long long fluxer_fork_thread_allocated_bytes(void);
