// SPDX-License-Identifier: AGPL-3.0-or-later

#include "native_shim_internal.h"

#include <dlfcn.h>
#include <libavutil/refstruct.h>
#include <stdatomic.h>

// A frame whose size nobody knows yet is decoded up to 1080p; a decoder that finds more asks.
#define FORK_UNKNOWN_FRAME_PIXELS ((int64_t)1920 * 1088)
#define FORK_UNKNOWN_PROBE_WIDTH 3840
#define FORK_UNKNOWN_PROBE_HEIGHT 2160
#define FORK_PROBE_FRAMES 3
// Where the header tells the size and chroma, FFmpeg still decodes the end of a very short stream:
// one frame, and tables that take nearly as much.
#define FORK_DESCRIBED_PROBE_FRAMES 2
#define FORK_DECODER_SLOTS 4
// Decoders keep tables of their own next to each frame (motion vectors, block types).
#define FORK_FRAME_OVERHEAD_DIVISOR 6
// Next to frames that have really been made, those tables count at their largest: HEVC's, which
// take half as much as an 8-bit frame.
#define FORK_MADE_FRAME_OVERHEAD_DIVISOR 2
#define FORK_FRAME_BUFFERS 96
#define FORK_SMALL_FRAME_BUFFER ((size_t)64 << 10)
// A decoder has a few kinds of tables, and up to 36 pictures with one or two of each.
#define FORK_TABLE_POOLS 32
#define FORK_TABLES 256
#define FORK_CODED_SIZES 8
#define FORK_ORDINARY_CODED_PIXELS ((int64_t)8192 * 4352)
// What a library asks malloc for in one piece is looked at from this size on, and never granted above
// the other, where libavutil has its own limit (`av_max_alloc`).
#define FORK_LARGE_PIECE ((size_t)1 << 20)
#define FORK_LARGEST_PIECE ((size_t)INT_MAX)
// What finished jobs may leave behind in malloc's hands.
#define FORK_KEPT_AFTER_JOBS ((size_t)64 << 20)

struct fork_decoder_frames {
    // Only to know it again: it may be gone.
    const void *decoder;
    int width;
    int height;
    int format;
    size_t frame_bytes;
    int requests;
    // The frames it is expected to hold when its first picture comes out, and the most ever.
    int expected;
    int most;
};

// Where a decoder gets the tables of its pictures, all of one size.
struct fork_table_pool {
    const AVRefStructPool *pool;
    size_t size;
};

// A size that H.264 or HEVC headers have declared for the pictures as they are coded.
struct fork_coded_size {
    unsigned int width;
    unsigned int height;
};

struct fluxer_fork_job {
    int active;
    struct fluxer_fork_job_memory memory;
    size_t refused;
    size_t output_bytes;
    long long allocated_before;
    struct fork_decoder_frames decoders[FORK_DECODER_SLOTS];
    // What FFmpeg decodes on its own to learn what the streams are.
    size_t probe_bytes;
    // While it does: the streams that may each hold a picture, how large each was expected to be,
    // what is larger, and one picture as it is made.
    int probed_streams;
    int64_t probe_pixels;
    size_t probe_larger_bytes;
    size_t probe_picture_bytes;
    struct fork_coded_size coded[FORK_CODED_SIZES];
    int coded_sizes;
    size_t coded_table_bytes;
    // The frame memory that decoders have really made. They use it again for later frames.
    const void *buffers[FORK_FRAME_BUFFERS];
    int buffer_count;
    size_t buffer_bytes;
    // The same for the tables of their pictures.
    struct fork_table_pool table_pools[FORK_TABLE_POOLS];
    int table_pool_count;
    const void *tables[FORK_TABLES];
    int table_count;
    size_t table_bytes;
    // Frames of sizes a stream has left behind; its decoder may still hold them.
    size_t earlier_bytes;
    // An animation decoded as a whole.
    size_t kept_bytes[FLUXER_FORK_KEPT_KINDS];
    // Asked for on top of the estimate.
    size_t more_bytes;
    long long began_ms;
};

static _Thread_local struct fluxer_fork_job fork_current_job;

typedef int (*fork_mallctl_fn)(const char *, void *, size_t *, void *, size_t);

struct fork_thread_counters {
    int looked_up;
    const uint64_t *allocated;
    const uint64_t *deallocated;
};

static _Thread_local struct fork_thread_counters fork_counters;

// jemalloc's own controls, or NULL where it is not loaded.
static fork_mallctl_fn fork_mallctl(void) {
    union {
        void *symbol;
        fork_mallctl_fn call;
    } mallctl = { .symbol = dlsym(RTLD_DEFAULT, "mallctl") };
    return mallctl.call;
}

static const uint64_t *fork_thread_counter(fork_mallctl_fn mallctl, const char *name) {
    const uint64_t *counter = NULL;
    size_t size = sizeof(counter);
    return mallctl(name, &counter, &size, NULL, 0) == 0 ? counter : NULL;
}

long long fluxer_fork_thread_allocated_bytes(void) {
    if (!fork_counters.looked_up) {
        fork_counters.looked_up = 1;
        fork_mallctl_fn mallctl = fork_mallctl();
        if (mallctl != NULL) {
            fork_counters.allocated = fork_thread_counter(mallctl, "thread.allocatedp");
            fork_counters.deallocated = fork_thread_counter(mallctl, "thread.deallocatedp");
        }
    }
    if (fork_counters.allocated == NULL || fork_counters.deallocated == NULL) return -1;
    // Memory one thread allocates and another frees leaves the difference negative on the second.
    return (long long)(*fork_counters.allocated - *fork_counters.deallocated);
}

void fluxer_fork_job_memory_begin(const struct fluxer_fork_job_memory *job) {
    assert(job != NULL);
    assert(!fork_current_job.active);
    memset(&fork_current_job, 0, sizeof(fork_current_job));
    fork_current_job.active = 1;
    fork_current_job.memory = *job;
    fork_current_job.allocated_before = fluxer_fork_thread_allocated_bytes();
    fork_current_job.began_ms = g_get_monotonic_time() / 1000;
}

// jemalloc keeps freed memory for some seconds, in the arena of the thread that had it. The next job
// is often on a thread of another arena, so that what finished jobs had came on top of what the
// running ones have, nearly the whole budget a second time. Here it goes back to the kernel each time
// jobs of a certain size in all have ended. In between the next ones use it again, which is faster.
static void fork_job_give_back(size_t bytes) {
    static atomic_size_t ended;
    if (atomic_fetch_add(&ended, bytes) + bytes < FORK_KEPT_AFTER_JOBS) return;
    atomic_store(&ended, 0);
    fork_mallctl_fn mallctl = fork_mallctl();
    // 4096 stands for all arenas (MALLCTL_ARENAS_ALL).
    if (mallctl != NULL) mallctl("arena.4096.purge", NULL, NULL, NULL, 0);
}

size_t fluxer_fork_job_memory_end(void) {
    fork_current_job.active = 0;
    fork_job_give_back(fork_current_job.memory.reserved);
    return fork_current_job.refused;
}

// 0 when the job may hold `total` bytes. Once refused, a job is over: every later question gets
// the same answer, so that a demuxer that reads past errors ends too.
static int fork_job_claim(struct fluxer_fork_job *job, size_t total) {
    if (job->refused != 0) return -1;
    if (total <= job->memory.reserved) return 0;
    if (job->memory.grow != NULL && job->memory.grow(job->memory.opaque, total) == 0) {
        job->memory.reserved = total;
        return 0;
    }
    job->refused = total;
    return -1;
}

static size_t fork_add(size_t left, size_t right) {
    return left > SIZE_MAX - right ? SIZE_MAX : left + right;
}

static size_t fork_multiply(size_t left, size_t right) {
    return right != 0 && left > SIZE_MAX / right ? SIZE_MAX : left * right;
}

static size_t fork_frame_bytes(int format, int width, int height) {
    if (width <= 0 || height <= 0 || width > INT_MAX - 64 || height > INT_MAX - 64) {
        return SIZE_MAX;
    }
    int bytes = av_image_get_buffer_size(
        format, FFALIGN(width, 64), FFALIGN(height, 32), 64);
    if (bytes <= 0) return SIZE_MAX;
    return (size_t)bytes + (size_t)bytes / FORK_FRAME_OVERHEAD_DIVISOR;
}

static void fork_decoder_frame_counts(const AVCodecContext *decoder, int *expected, int *most) {
    int delay = FFMAX(decoder->has_b_frames, 0);
    int references = FFMAX(decoder->refs, 0);
    switch (decoder->codec_id) {
        case AV_CODEC_ID_H264:
            *expected = delay + 3;
            *most = delay + FFMAX(references, 6);
            break;
        case AV_CODEC_ID_HEVC:
            *expected = delay + 3;
            *most = delay + 6;
            break;
        case AV_CODEC_ID_VP9:
            *expected = 3;
            *most = 10;
            break;
        case AV_CODEC_ID_AV1:
            *expected = 2;
            *most = 2;
            break;
        case AV_CODEC_ID_VP8:
            *expected = 3;
            *most = 6;
            break;
        case AV_CODEC_ID_GIF:
        case AV_CODEC_ID_MJPEG:
        case AV_CODEC_ID_BMP:
            *expected = 1;
            *most = 2;
            break;
        default:
            *expected = 3;
            *most = 4;
            break;
    }
}

// The frames that decoders are expected to hold, or have made if that is more.
static size_t fork_job_frame_bytes(const struct fluxer_fork_job *job) {
    size_t expected = fork_add(job->probe_bytes, job->probe_larger_bytes);
    expected = fork_add(expected, job->coded_table_bytes);
    expected = fork_add(expected, job->earlier_bytes);
    for (int i = 0; i < FORK_DECODER_SLOTS; i++) {
        const struct fork_decoder_frames *frames = &job->decoders[i];
        if (frames->decoder == NULL || frames->frame_bytes == 0) continue;
        int held = FFMIN(FFMAX(frames->requests, frames->expected), frames->most);
        expected = fork_add(expected, fork_multiply(frames->frame_bytes, (size_t)held));
    }
    size_t made = fork_add(job->buffer_bytes, job->probe_picture_bytes);
    // There can be more tables than frames: H.264 makes them for a picture that is only missing, and
    // shows the one before it.
    made = fork_add(made, FFMAX(made / FORK_MADE_FRAME_OVERHEAD_DIVISOR, job->table_bytes));
    return FFMAX(expected, made);
}

static size_t fork_job_media_bytes(const struct fluxer_fork_job *job) {
    size_t total = fork_add(job->memory.fixed, job->output_bytes);
    total = fork_add(total, job->more_bytes);
    total = fork_add(total, fork_job_frame_bytes(job));
    for (int i = 0; i < FLUXER_FORK_KEPT_KINDS; i++) {
        total = fork_add(total, job->kept_bytes[i]);
    }
    return total;
}

static int fork_job_claim_media(struct fluxer_fork_job *job) {
    return fork_job_claim(job, fork_job_media_bytes(job));
}

static void fork_job_end_probe(struct fluxer_fork_job *job) {
    if (job->probed_streams == 0) return;
    job->probe_bytes = 0;
    job->probed_streams = 0;
    job->probe_larger_bytes = 0;
    job->probe_picture_bytes = 0;
    job->coded_sizes = 0;
    job->buffer_count = 0;
    job->buffer_bytes = 0;
    job->table_count = 0;
    job->table_bytes = 0;
}

static struct fork_decoder_frames *fork_job_decoder(
    struct fluxer_fork_job *job,
    const AVCodecContext *decoder
) {
    struct fork_decoder_frames *slot = NULL;
    for (int i = 0; i < FORK_DECODER_SLOTS && slot == NULL; i++) {
        if (job->decoders[i].decoder == decoder) slot = &job->decoders[i];
    }
    for (int i = 0; i < FORK_DECODER_SLOTS && slot == NULL; i++) {
        if (job->decoders[i].decoder == NULL) slot = &job->decoders[i];
    }
    if (slot == NULL) slot = &job->decoders[FORK_DECODER_SLOTS - 1];
    if (slot->decoder != decoder) {
        if (slot->frame_bytes != 0) {
            job->earlier_bytes = fork_add(job->earlier_bytes, slot->frame_bytes);
        }
        memset(slot, 0, sizeof(*slot));
        slot->decoder = decoder;
    }
    // Both can change with the stream.
    fork_decoder_frame_counts(decoder, &slot->expected, &slot->most);
    return slot;
}

static struct fork_decoder_frames *fork_job_frames_of(
    struct fluxer_fork_job *job,
    const AVCodecContext *decoder,
    int width,
    int height,
    int format
) {
    struct fork_decoder_frames *frames = fork_job_decoder(job, decoder);
    if (frames->width == width && frames->height == height && frames->format == format) {
        return frames;
    }
    int held = FFMIN(frames->requests, 2);
    job->earlier_bytes = fork_add(
        job->earlier_bytes, fork_multiply(frames->frame_bytes, (size_t)held));
    frames->width = width;
    frames->height = height;
    frames->format = format;
    frames->frame_bytes = fork_frame_bytes(format, width, height);
    frames->requests = 0;
    return frames;
}

static int fork_job_get_buffer(AVCodecContext *decoder, AVFrame *frame, int flags) {
    struct fluxer_fork_job *job = &fork_current_job;
    if (job->active) {
        struct fork_decoder_frames *frames = fork_job_frames_of(
            job, decoder, frame->width, frame->height, frame->format);
        if (frames->requests < INT_MAX) frames->requests++;
        if (fork_job_claim_media(job) != 0) return AVERROR(ENOMEM);
    }
    return avcodec_default_get_buffer2(decoder, frame, flags);
}

// Most decoders ask this when they learn a size, before they make tables for it.
static enum AVPixelFormat fork_job_get_format(
    AVCodecContext *decoder,
    const enum AVPixelFormat *formats
) {
    enum AVPixelFormat format = avcodec_default_get_format(decoder, formats);
    struct fluxer_fork_job *job = &fork_current_job;
    if (!job->active || format == AV_PIX_FMT_NONE) return format;
    (void)fork_job_frames_of(
        job, decoder, FFMAX(decoder->width, decoder->coded_width),
        FFMAX(decoder->height, decoder->coded_height), format);
    return fork_job_claim_media(job) == 0 ? format : AV_PIX_FMT_NONE;
}

void fluxer_fork_job_memory_decoder(AVCodecContext *decoder) {
    struct fluxer_fork_job *job = &fork_current_job;
    if (!job->active || decoder == NULL || decoder->codec == NULL) return;
    fork_job_end_probe(job);
    if ((decoder->codec->capabilities & AV_CODEC_CAP_DR1) != 0) {
        decoder->get_buffer2 = fork_job_get_buffer;
        decoder->get_format = fork_job_get_format;
        return;
    }
    // dav1d and libaom bring their own frame memory. They are held to the size the container
    // declares: what is larger inside fails, and what is declared is asked for here. The bit depth
    // and chroma can change with any sequence header, so they count at their largest, which also
    // covers the eight references of an ordinary 8-bit stream.
    int width = FFMAX(decoder->width, 1);
    int height = FFMAX(decoder->height, 1);
    int64_t pixels = (int64_t)FFALIGN(width, 128) * FFALIGN(height, 128);
    decoder->max_pixels = FFMIN(
        decoder->max_pixels, FFMAX(pixels, FORK_UNKNOWN_FRAME_PIXELS));
    struct fork_decoder_frames *frames = fork_job_decoder(job, decoder);
    frames->width = width;
    frames->height = height;
    frames->format = AV_PIX_FMT_YUV444P12;
    frames->frame_bytes = fork_frame_bytes(frames->format, width, height);
    // A refusal shows at the first packet read, and in the end of the job.
    (void)fork_job_claim_media(job);
}

// Whether the header says enough for a stream's frames to be known without decoding one.
static int fork_header_describes_frames(const AVCodecParameters *parameters) {
    if (parameters->extradata_size <= 0) return 0;
    switch (parameters->codec_id) {
        case AV_CODEC_ID_H264:
        case AV_CODEC_ID_HEVC:
        case AV_CODEC_ID_AV1:
        case AV_CODEC_ID_MPEG4:
            return 1;
        default:
            return 0;
    }
}

// FFmpeg decodes the first frames of some streams with decoders of its own to learn what they
// are, and offers no way to be asked for each. So they are held to the size the container
// declares, and those frames are asked for before. What is larger or more inside is asked for in
// the functions of libavutil below.
int fluxer_fork_job_memory_probe(const AVFormatContext *format, AVDictionary **options) {
    struct fluxer_fork_job *job = &fork_current_job;
    if (!job->active) return 0;
    fork_job_end_probe(job);
    for (unsigned int i = 0; i < format->nb_streams; i++) {
        const AVStream *stream = format->streams[i];
        if (stream == NULL || stream->codecpar == NULL ||
            stream->codecpar->codec_type != AVMEDIA_TYPE_VIDEO) continue;
        int width = stream->codecpar->width;
        int height = stream->codecpar->height;
        if (width <= 0 || height <= 0) {
            // A transport stream declares nothing. The demuxer's next read finds it out.
            width = FORK_UNKNOWN_PROBE_WIDTH;
            height = FORK_UNKNOWN_PROBE_HEIGHT;
        } else {
            int64_t declared = FFMAX((int64_t)width * height, FORK_UNKNOWN_FRAME_PIXELS);
            const AVDictionaryEntry *limit = av_dict_get(options[i], "max_pixels", NULL, 0);
            if (limit != NULL && declared < strtoll(limit->value, NULL, 10) &&
                av_dict_set_int(&options[i], "max_pixels", declared, 0) < 0) {
                return AVERROR(ENOMEM);
            }
        }
        int frames = fork_header_describes_frames(stream->codecpar)
            ? FORK_DESCRIBED_PROBE_FRAMES : FORK_PROBE_FRAMES;
        size_t frame_bytes = fork_frame_bytes(AV_PIX_FMT_YUV420P, width, height);
        job->probe_bytes = fork_add(
            job->probe_bytes, fork_multiply(frame_bytes, (size_t)frames));
        int64_t pixels = (int64_t)FFALIGN(width, 64) * FFALIGN(height, 64);
        job->probe_pixels = job->probed_streams == 0
            ? pixels : FFMIN(job->probe_pixels, pixels);
        job->probed_streams++;
    }
    return fork_job_claim_media(job) == 0 ? 0 : AVERROR(ENOMEM);
}

// The next six, and the allocators after them, take the place of functions of libavutil, which
// FFmpeg's other libraries then call here: the dynamic linker looks in the program first. There is no
// option or callback for what they do.
//
// The pictures of H.264 and HEVC can be cropped, and FFmpeg holds only what is left of them to
// `max_pixels`. The size as coded passes through here when such a header is read, before anything
// is made for it.
typedef int (*fork_check_size_fn)(unsigned int, unsigned int, int, void *);
typedef int (*fork_plane_sizes_fn)(size_t *, enum AVPixelFormat, int, const ptrdiff_t *);
typedef AVBufferRef *(*fork_pool_get_fn)(AVBufferPool *);
typedef AVRefStructPool *(*fork_table_pool_alloc_fn)(size_t, unsigned);
typedef AVRefStructPool *(*fork_table_pool_alloc_ext_fn)(
    size_t, unsigned, AVRefStructOpaque, int (*)(AVRefStructOpaque, void *),
    void (*)(AVRefStructOpaque, void *), void (*)(AVRefStructOpaque, void *),
    void (*)(AVRefStructOpaque));
typedef void *(*fork_table_get_fn)(AVRefStructPool *);

static union fork_libavutil_function {
    void *symbol;
    fork_check_size_fn check_size;
    fork_plane_sizes_fn plane_sizes;
    fork_pool_get_fn pool_get;
    fork_table_pool_alloc_fn table_pool_alloc;
    fork_table_pool_alloc_ext_fn table_pool_alloc_ext;
    fork_table_get_fn table_get;
} fork_libavutil_function(_Atomic(void *) *found, const char *name) {
    void *symbol = atomic_load_explicit(found, memory_order_relaxed);
    if (symbol == NULL) {
        symbol = dlsym(RTLD_NEXT, name);
        if (symbol == NULL) abort();
        atomic_store_explicit(found, symbol, memory_order_relaxed);
    }
    return (union fork_libavutil_function){ .symbol = symbol };
}

static int fork_job_claim_coded_size(
    struct fluxer_fork_job *job,
    unsigned int width,
    unsigned int height
) {
    // A parser and a decoder each read the same header, and neither may go on.
    if (job->refused != 0) return -1;
    int64_t pixels = (int64_t)width * height;
    if (job->probed_streams == 0) {
        // The job's own decoder asks for its frames itself, but only once it has tables for them.
        if (pixels <= FORK_ORDINARY_CODED_PIXELS) return 0;
        size_t tables = (size_t)pixels / 8 * 3;
        if (tables <= job->coded_table_bytes) return 0;
        job->coded_table_bytes = tables;
        return fork_job_claim_media(job);
    }
    if (pixels <= job->probe_pixels) return 0;
    for (int i = 0; i < job->coded_sizes; i++) {
        if (job->coded[i].width == width && job->coded[i].height == height) return 0;
    }
    if (job->coded_sizes == FORK_CODED_SIZES) return -1;
    job->coded[job->coded_sizes++] = (struct fork_coded_size){ width, height };
    // Half a frame more for the tables, which HEVC makes for the whole picture at once.
    size_t frame_bytes = fork_frame_bytes(AV_PIX_FMT_YUV420P, (int)width, (int)height);
    job->probe_larger_bytes = fork_add(job->probe_larger_bytes, fork_multiply(
        fork_multiply(frame_bytes / 2, 5), (size_t)job->probed_streams));
    return fork_job_claim_media(job);
}

int av_image_check_size(unsigned int width, unsigned int height, int log_offset, void *log) {
    static _Atomic(void *) found;
    int result = fork_libavutil_function(&found, "av_image_check_size")
        .check_size(width, height, log_offset, log);
    struct fluxer_fork_job *job = &fork_current_job;
    if (result < 0 || !job->active) return result;
    return fork_job_claim_coded_size(job, width, height) == 0 ? result : AVERROR(ENOMEM);
}

// The planes of a frame that a decoder is about to make: the first time its chroma and bit depth
// are known. While FFmpeg probes, one more picture than there are is always asked for.
int av_image_fill_plane_sizes(
    size_t sizes[4],
    enum AVPixelFormat format,
    int height,
    const ptrdiff_t line_sizes[4]
) {
    static _Atomic(void *) found;
    int result = fork_libavutil_function(&found, "av_image_fill_plane_sizes")
        .plane_sizes(sizes, format, height, line_sizes);
    struct fluxer_fork_job *job = &fork_current_job;
    if (result < 0 || !job->active || job->probed_streams == 0) return result;
    size_t picture = 0;
    for (int i = 0; i < 4; i++) picture = fork_add(picture, sizes[i]);
    job->probe_picture_bytes = picture;
    return fork_job_claim_media(job) == 0 ? result : AVERROR(ENOMEM);
}

// The memory of a decoder's frames, one plane at a time. How many frames a stream holds on to is
// its own choice.
AVBufferRef *av_buffer_pool_get(AVBufferPool *pool) {
    static _Atomic(void *) found;
    struct fluxer_fork_job *job = &fork_current_job;
    if (job->active && job->refused != 0) return NULL;
    AVBufferRef *buffer = fork_libavutil_function(&found, "av_buffer_pool_get").pool_get(pool);
    if (!job->active || buffer == NULL || buffer->size < FORK_SMALL_FRAME_BUFFER) return buffer;
    for (int i = 0; i < job->buffer_count; i++) {
        if (job->buffers[i] == buffer->data) return buffer;
    }
    if (job->buffer_count < FORK_FRAME_BUFFERS) job->buffers[job->buffer_count++] = buffer->data;
    job->buffer_bytes = fork_add(job->buffer_bytes, buffer->size);
    if (fork_job_claim_media(job) != 0) av_buffer_unref(&buffer);
    return buffer;
}

// The tables of a picture come from pools of another kind, which tell nobody how large they are.
static AVRefStructPool *fork_job_table_pool(AVRefStructPool *pool, size_t size) {
    struct fluxer_fork_job *job = &fork_current_job;
    if (!job->active || pool == NULL) return pool;
    int place = 0;
    while (place < FORK_TABLE_POOLS && job->table_pools[place].pool != pool) place++;
    if (place == FORK_TABLE_POOLS) {
        if (size < FORK_SMALL_FRAME_BUFFER) return pool;
        place = job->table_pool_count++ % FORK_TABLE_POOLS;
    }
    job->table_pools[place] = (struct fork_table_pool){ pool, size };
    return pool;
}

AVRefStructPool *av_refstruct_pool_alloc(size_t size, unsigned flags) {
    static _Atomic(void *) found;
    return fork_job_table_pool(
        fork_libavutil_function(&found, "av_refstruct_pool_alloc").table_pool_alloc(size, flags),
        size);
}

AVRefStructPool *av_refstruct_pool_alloc_ext_c(
    size_t size,
    unsigned flags,
    AVRefStructOpaque opaque,
    int (*init)(AVRefStructOpaque, void *),
    void (*reset)(AVRefStructOpaque, void *),
    void (*free_entry)(AVRefStructOpaque, void *),
    void (*free_pool)(AVRefStructOpaque)
) {
    static _Atomic(void *) found;
    return fork_job_table_pool(
        fork_libavutil_function(&found, "av_refstruct_pool_alloc_ext_c")
            .table_pool_alloc_ext(size, flags, opaque, init, reset, free_entry, free_pool),
        size);
}

void *av_refstruct_pool_get(AVRefStructPool *pool) {
    static _Atomic(void *) found;
    struct fluxer_fork_job *job = &fork_current_job;
    if (job->active && job->refused != 0) return NULL;
    void *table = fork_libavutil_function(&found, "av_refstruct_pool_get").table_get(pool);
    if (!job->active || table == NULL) return table;
    size_t size = 0;
    for (int i = 0; i < FORK_TABLE_POOLS && size == 0; i++) {
        if (job->table_pools[i].pool == pool) size = job->table_pools[i].size;
    }
    if (size < FORK_SMALL_FRAME_BUFFER) return table;
    for (int i = 0; i < job->table_count; i++) {
        if (job->tables[i] == table) return table;
    }
    if (job->table_count < FORK_TABLES) job->tables[job->table_count++] = table;
    job->table_bytes = fork_add(job->table_bytes, size);
    if (fork_job_claim_media(job) != 0) av_refstruct_unref(&table);
    return table;
}

// Everything else that FFmpeg's other libraries ask libavutil for, at the moment they do: packets as
// large as the file, sound as long as one of its packets, and tables that a header only names the size
// of. Returns `bytes` if the job may hold that much more, or else a size that the real function refuses
// in its own way, as it would without memory.
static size_t fork_job_piece(size_t bytes) {
    struct fluxer_fork_job *job = &fork_current_job;
    if (!job->active || bytes < FORK_LARGE_PIECE || bytes > FORK_LARGEST_PIECE) return bytes;
    long long allocated = fluxer_fork_thread_allocated_bytes();
    size_t held = allocated > job->allocated_before
        ? (size_t)(allocated - job->allocated_before) : 0;
    size_t total = fork_add(held, bytes);
    if (job->refused == 0 && total <= job->memory.reserved) return bytes;
    return fork_job_claim(job, fork_add(total, total / 4)) == 0 ? bytes : SIZE_MAX / 2;
}

static size_t fork_job_pieces(size_t count, size_t size) {
    return fork_job_piece(fork_multiply(count, size));
}

// A buffer that is large enough already stays as it is.
static size_t fork_job_larger_piece(const unsigned int *size, size_t bytes) {
    return bytes <= *size ? bytes : fork_job_piece(bytes);
}

#define FORK_ALLOCATOR(type, name, parameters, arguments) \
    type name parameters { \
        static _Atomic(void *) found; \
        union { \
            void *symbol; \
            type(*call) parameters; \
        } real = { .symbol = fork_libavutil_function(&found, #name).symbol }; \
        return real.call arguments; \
    }

FORK_ALLOCATOR(void *, av_malloc, (size_t size), (fork_job_piece(size)))
FORK_ALLOCATOR(void *, av_mallocz, (size_t size), (fork_job_piece(size)))
FORK_ALLOCATOR(void *, av_malloc_array, (size_t count, size_t size), (1, fork_job_pieces(count, size)))
FORK_ALLOCATOR(void *, av_calloc, (size_t count, size_t size), (1, fork_job_pieces(count, size)))
FORK_ALLOCATOR(void *, av_memdup, (const void *from, size_t size), (from, fork_job_piece(size)))
FORK_ALLOCATOR(void *, av_realloc, (void *old, size_t size), (old, fork_job_piece(size)))
FORK_ALLOCATOR(void *, av_realloc_f, (void *old, size_t count, size_t size),
    (old, 1, fork_job_pieces(count, size)))
FORK_ALLOCATOR(void *, av_realloc_array, (void *old, size_t count, size_t size),
    (old, 1, fork_job_pieces(count, size)))
FORK_ALLOCATOR(int, av_reallocp, (void *old, size_t size), (old, fork_job_piece(size)))
FORK_ALLOCATOR(int, av_reallocp_array, (void *old, size_t count, size_t size),
    (old, 1, fork_job_pieces(count, size)))
FORK_ALLOCATOR(void *, av_fast_realloc, (void *old, unsigned int *size, size_t least),
    (old, size, fork_job_larger_piece(size, least)))
FORK_ALLOCATOR(void, av_fast_malloc, (void *old, unsigned int *size, size_t least),
    (old, size, fork_job_larger_piece(size, least)))
FORK_ALLOCATOR(void, av_fast_mallocz, (void *old, unsigned int *size, size_t least),
    (old, size, fork_job_larger_piece(size, least)))
FORK_ALLOCATOR(AVBufferRef *, av_buffer_alloc, (size_t size), (fork_job_piece(size)))
FORK_ALLOCATOR(AVBufferRef *, av_buffer_allocz, (size_t size), (fork_job_piece(size)))
FORK_ALLOCATOR(int, av_buffer_realloc, (AVBufferRef **buffer, size_t size),
    (buffer, fork_job_piece(size)))
FORK_ALLOCATOR(void *, av_refstruct_alloc_ext_c,
    (size_t size, unsigned flags, AVRefStructOpaque opaque,
        void (*free_it)(AVRefStructOpaque, void *)),
    (fork_job_piece(size), flags, opaque, free_it))

int fluxer_fork_job_memory_output(int width, int height) {
    struct fluxer_fork_job *job = &fork_current_job;
    if (!job->active) return FLUXER_NATIVE_STATUS_OK;
    if (fluxer_fork_job_memory_over()) return FLUXER_NATIVE_STATUS_ALLOCATION_FAILED;
    size_t pixels = fork_multiply((size_t)FFMAX(width, 0), (size_t)FFMAX(height, 0));
    job->output_bytes = FFMAX(
        job->output_bytes, fork_multiply(pixels, job->memory.output_bytes_per_pixel));
    return fork_job_claim_media(job) == 0 ? FLUXER_NATIVE_STATUS_OK
                                          : FLUXER_NATIVE_STATUS_ALLOCATION_FAILED;
}

int fluxer_fork_job_memory_keep(
    enum fluxer_fork_kept kind,
    int kept,
    int capacity,
    size_t frame_bytes
) {
    struct fluxer_fork_job *job = &fork_current_job;
    if (!job->active) return FLUXER_NATIVE_STATUS_OK;
    // A buffer that is full moves to a larger one, and for that moment there are two.
    int frames = kept < capacity || kept == 0 ? kept + 1 : FFMIN(kept, INT_MAX / 2) * 2;
    job->kept_bytes[kind] = fork_multiply((size_t)frames, frame_bytes);
    return fork_job_claim_media(job) == 0 ? FLUXER_NATIVE_STATUS_OK
                                          : FLUXER_NATIVE_STATUS_ALLOCATION_FAILED;
}

int fluxer_fork_job_memory_over(void) {
    struct fluxer_fork_job *job = &fork_current_job;
    if (!job->active) return 0;
    if (job->refused != 0) return 1;
    long long allocated = fluxer_fork_thread_allocated_bytes();
    if (allocated < 0 || allocated <= job->allocated_before) return 0;
    size_t held = (size_t)(allocated - job->allocated_before);
    if (held <= job->memory.reserved) return 0;
    return fork_job_claim(job, fork_add(held, held / 4)) != 0;
}

struct fluxer_fork_job *fluxer_fork_job_memory_current(void) {
    return fork_current_job.active ? &fork_current_job : NULL;
}

int fluxer_fork_job_memory_more(struct fluxer_fork_job *job, size_t bytes) {
    if (job == NULL) return 0;
    job->more_bytes = fork_add(job->more_bytes, bytes);
    return fork_job_claim(job, fork_add(job->memory.estimated, job->more_bytes));
}

long long fluxer_fork_job_memory_age_ms(const struct fluxer_fork_job *job) {
    return job == NULL ? 0 : g_get_monotonic_time() / 1000 - job->began_ms;
}

// This one takes the place of libjxl's, which libvips calls to have the metadata of a JPEG XL
// decompressed. The file does not say how large it will be, so libvips keeps it as it is instead, and
// finds nothing in it. Nobody needs it: how a picture is to be turned is no part of it in this format.
int JxlDecoderSetDecompressBoxes(void *decoder, int decompress);

int JxlDecoderSetDecompressBoxes(void *decoder, int decompress) {
    (void)decoder;
    (void)decompress;
    return 0;
}
