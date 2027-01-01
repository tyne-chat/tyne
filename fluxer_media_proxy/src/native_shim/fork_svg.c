// SPDX-License-Identifier: AGPL-3.0-or-later

// Fork: SVG is drawn in a process of its own.
//
// An SVG is a program for a renderer, so nothing in its header says what drawing it takes: a
// picture inside it, a filter or a pile of groups can need any amount of memory and time. librsvg
// has no limits to set, and where memory runs out it aborts. So the drawing runs in a child that
// the kernel holds to a limit and that is killed when its time is up; whatever happens there, the
// proxy goes on.
//
// The child is this same program, started again with arguments that `fork_svg_child` below picks
// up before `main` runs. It gets the file and hands back the pixels in shared memory, and has none
// of the proxy's environment, files or connections.
//
// An image loaded here knows its size; its pixels are drawn when something first asks for them.

#define _GNU_SOURCE

#include "fork_svg.h"

#include "fork_job_memory.h"
#include "native_shim_internal.h"

int fluxer_fork_svg_is(const void *data, size_t length) {
    const char *loader = vips_foreign_find_load_buffer(data, length);
    if (loader == NULL) {
        vips_error_clear();
        return 0;
    }
    return g_str_has_prefix(loader, "VipsForeignLoadSvg");
}

#if defined(__linux__) && defined(__GLIBC__)

#include <fcntl.h>
#include <malloc.h>
#include <poll.h>
#include <signal.h>
#include <spawn.h>
#include <sys/mman.h>
#include <sys/pidfd.h>
#include <sys/prctl.h>
#include <sys/resource.h>
#include <sys/wait.h>
#include <unistd.h>

#define FORK_SVG_CHILD "fork-draw-svg"
#define FORK_SVG_READ_SIZE "size"
#define FORK_SVG_DRAW "draw"

// What the estimate of every SVG has for its child (fork_image_memory.rs, which counts the pixels
// too), and what a drawing that needs more may use if the job is granted it.
#define FORK_SVG_MEMORY ((size_t)96 << 20)
#define FORK_SVG_MORE_MEMORY ((size_t)512 << 20)
// A request gives up after 15 seconds.
#define FORK_SVG_JOB_MS 10000
#define FORK_SVG_READ_SIZE_MS 3000
#define FORK_SVG_CPU_SECONDS 12

#define FORK_SVG_BANDS 4
#define FORK_SVG_ROWS 256
#define FORK_SVG_MAX_SIDE 65535

enum { FORK_SVG_INPUT = 3, FORK_SVG_OUTPUT = 4, FORK_SVG_FIRST_FREE = 5 };

// The start of the output; the pixels follow at FORK_SVG_PIXELS.
struct fork_svg_size {
    int width;
    int height;
    double xres;
    double yres;
};
#define FORK_SVG_PIXELS 4096

// The child.

static VipsImage *fork_svg_child_load(int argc, char **argv) {
    assert(argc == 5);
    if (fluxer_vips_init(argv[0]) != FLUXER_NATIVE_STATUS_OK) return NULL;
    vips_operation_block_set("VipsForeignLoad", TRUE);
    vips_operation_block_set("VipsForeignLoadSvg", FALSE);
    fluxer_vips_tune_for_server(1);
    off_t length = lseek(FORK_SVG_INPUT, 0, SEEK_END);
    if (length <= 0) return NULL;
    void *data = mmap(NULL, (size_t)length, PROT_READ, MAP_SHARED, FORK_SVG_INPUT, 0);
    if (data == MAP_FAILED) return NULL;
    // safety-lint-ignore[native-decoder-limit]: in the child process, which the kernel holds to its limit
    return vips_image_new_from_buffer(
        data, (size_t)length, "", "access", VIPS_ACCESS_SEQUENTIAL, "fail_on",
        VIPS_FAIL_ON_ERROR, "scale", g_ascii_strtod(argv[4], NULL), NULL);
}

static int fork_svg_child_draw(VipsImage *image, uint8_t *pixels) {
    VipsRegion *region = vips_region_new(image);
    if (region == NULL) return -1;
    int width = vips_image_get_width(image);
    int height = vips_image_get_height(image);
    size_t row = (size_t)width * FORK_SVG_BANDS;
    for (int top = 0; top < height; top += FORK_SVG_ROWS) {
        VipsRect rows = { 0, top, width, VIPS_MIN(FORK_SVG_ROWS, height - top) };
        if (vips_region_prepare(region, &rows) != 0) return -1;
        for (int y = top; y < top + rows.height; y++) {
            memcpy(pixels + (size_t)y * row, VIPS_REGION_ADDR(region, 0, y), row);
        }
    }
    return 0;
}

static int fork_svg_child_run(int argc, char **argv) {
    VipsImage *image = fork_svg_child_load(argc, argv);
    if (image == NULL ||
        vips_image_get_bands(image) != FORK_SVG_BANDS ||
        vips_image_get_format(image) != VIPS_FORMAT_UCHAR ||
        vips_image_get_interpretation(image) != VIPS_INTERPRETATION_sRGB) return 1;
    off_t length = lseek(FORK_SVG_OUTPUT, 0, SEEK_END);
    if (length < FORK_SVG_PIXELS) return 1;
    uint8_t *output = mmap(
        NULL, (size_t)length, PROT_READ | PROT_WRITE, MAP_SHARED, FORK_SVG_OUTPUT, 0);
    if (output == MAP_FAILED) return 1;
    struct fork_svg_size size = {
        .width = vips_image_get_width(image),
        .height = vips_image_get_height(image),
        .xres = vips_image_get_xres(image),
        .yres = vips_image_get_yres(image),
    };
    if (strcmp(argv[3], FORK_SVG_DRAW) == 0) {
        size_t pixels = (size_t)size.width * (size_t)size.height * FORK_SVG_BANDS;
        if ((size_t)length != FORK_SVG_PIXELS + pixels) return 1;
        if (fork_svg_child_draw(image, output + FORK_SVG_PIXELS) != 0) return 1;
    }
    memcpy(output, &size, sizeof(size));
    return 0;
}

// Before `main`, also of a test: glibc hands a constructor the arguments of the program.
__attribute__((constructor)) static void fork_svg_child(int argc, char **argv) {
    if (argc != 5 || strcmp(argv[1], FORK_SVG_CHILD) != 0) return;
    rlim_t memory = (rlim_t)strtoull(argv[2], NULL, 10);
    const struct rlimit data = { memory, memory };
    const struct rlimit cpu = { FORK_SVG_CPU_SECONDS, FORK_SVG_CPU_SECONDS };
    const struct rlimit core = { 0, 0 };
    if (setrlimit(RLIMIT_DATA, &data) != 0 || setrlimit(RLIMIT_CPU, &cpu) != 0 ||
        setrlimit(RLIMIT_CORE, &core) != 0) _exit(2);
    // Nobody waits for it once the proxy is gone.
    prctl(PR_SET_PDEATHSIG, SIGKILL);
    prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0);
    mallopt(M_ARENA_MAX, 1);
    _exit(fork_svg_child_run(argc, argv));
}

// The proxy's side.

struct fork_svg {
    // Borrowed, like every buffer an image is loaded from.
    const void *data;
    size_t length;
    double scale;
    struct fork_svg_size size;
    // The job the image was loaded for, which waits while a thread of vips asks for pixels.
    struct fluxer_fork_job *job;
    GMutex lock;
    int tried;
    uint8_t *output;
    size_t output_length;
};

// What the child may know: where fonts and libraries are.
static const char *const fork_svg_environment[] = {
    "HOME=", "LANG=", "LC_ALL=", "LC_CTYPE=", "LD_LIBRARY_PATH=",
    "FONTCONFIG_FILE=", "FONTCONFIG_PATH=", "XDG_CACHE_HOME=", "XDG_DATA_HOME=",
};

static int fork_svg_spawn(
    pid_t *child, int input, int output, size_t memory, const char *task, double scale
) {
    extern char **environ;
    char *environment[G_N_ELEMENTS(fork_svg_environment) + 1] = {0};
    size_t variables = 0;
    for (char **variable = environ; *variable != NULL; variable++) {
        for (size_t i = 0; i < G_N_ELEMENTS(fork_svg_environment); i++) {
            if (variables < G_N_ELEMENTS(fork_svg_environment) &&
                g_str_has_prefix(*variable, fork_svg_environment[i])) {
                environment[variables++] = *variable;
            }
        }
    }
    char memory_text[32];
    char scale_text[G_ASCII_DTOSTR_BUF_SIZE];
    snprintf(memory_text, sizeof(memory_text), "%zu", memory);
    g_ascii_dtostr(scale_text, sizeof(scale_text), scale);
    char *const arguments[] = {
        "fluxer-media-proxy", FORK_SVG_CHILD, memory_text, (char *)task, scale_text, NULL,
    };
    posix_spawn_file_actions_t files;
    if (posix_spawn_file_actions_init(&files) != 0) return -1;
    int failed =
        posix_spawn_file_actions_addopen(&files, STDIN_FILENO, "/dev/null", O_RDONLY, 0) ||
        posix_spawn_file_actions_addopen(&files, STDOUT_FILENO, "/dev/null", O_WRONLY, 0) ||
        posix_spawn_file_actions_addopen(&files, STDERR_FILENO, "/dev/null", O_WRONLY, 0) ||
        posix_spawn_file_actions_adddup2(&files, input, FORK_SVG_INPUT) ||
        posix_spawn_file_actions_adddup2(&files, output, FORK_SVG_OUTPUT) ||
        posix_spawn_file_actions_addclosefrom_np(&files, FORK_SVG_FIRST_FREE) ||
        posix_spawn(child, "/proc/self/exe", &files, NULL, arguments, environment);
    posix_spawn_file_actions_destroy(&files);
    return failed ? -1 : 0;
}

// A descriptor above those the child will use, so that none of its copies replaces another.
static int fork_svg_descriptor(int descriptor) {
    if (descriptor < 0) return -1;
    int moved = fcntl(descriptor, F_DUPFD_CLOEXEC, FORK_SVG_FIRST_FREE);
    close(descriptor);
    return moved;
}

static int fork_svg_shared_memory(size_t length) {
    int file = fork_svg_descriptor(
        memfd_create("fork-svg", MFD_CLOEXEC | MFD_ALLOW_SEALING));
    if (file < 0) return -1;
    if (ftruncate(file, (off_t)length) != 0 ||
        fcntl(file, F_ADD_SEALS, F_SEAL_GROW | F_SEAL_SHRINK) != 0) {
        close(file);
        return -1;
    }
    return file;
}

static int fork_svg_write(int file, const uint8_t *data, size_t length) {
    size_t written = 0;
    while (written < length) {
        ssize_t count = pwrite(file, data + written, length - written, (off_t)written);
        if (count < 0 && errno == EINTR) continue;
        if (count <= 0) return -1;
        written += (size_t)count;
    }
    return 0;
}

// 0 when the child ended well in its time. It is gone in any case.
static int fork_svg_wait(pid_t child, long long milliseconds) {
    gint64 until = g_get_monotonic_time() + milliseconds * 1000;
    int ended = pidfd_open(child, 0);
    int ready = ended < 0 ? -1 : 0;
    while (ready == 0) {
        gint64 left = (until - g_get_monotonic_time()) / 1000;
        if (left <= 0) break;
        struct pollfd end = { .fd = ended, .events = POLLIN };
        ready = poll(&end, 1, (int)left);
        if (ready < 0 && errno == EINTR) ready = 0;
    }
    if (ended >= 0) close(ended);
    if (ready <= 0) kill(child, SIGKILL);
    int status = 0;
    while (waitpid(child, &status, 0) < 0) {
        if (errno != EINTR) return -1;
    }
    if (ready <= 0) {
        vips_error("svg", "drawing took more than %lld ms", milliseconds);
        return -1;
    }
    if (WIFSIGNALED(status)) vips_error("svg", "drawing ended with signal %d", WTERMSIG(status));
    return WIFEXITED(status) && WEXITSTATUS(status) == 0 ? 0 : -1;
}

static int fork_svg_child_output(
    const struct fork_svg *svg, const char *task, size_t memory, int output
) {
    int limit = strcmp(task, FORK_SVG_DRAW) == 0 ? FORK_SVG_JOB_MS : FORK_SVG_READ_SIZE_MS;
    long long milliseconds =
        FFMIN(limit, FORK_SVG_JOB_MS - fluxer_fork_job_memory_age_ms(svg->job));
    if (milliseconds <= 0) {
        vips_error("svg", "no time left to draw");
        return -1;
    }
    int input = fork_svg_shared_memory(svg->length);
    if (input < 0) return -1;
    pid_t child = 0;
    int spawned = fork_svg_write(input, svg->data, svg->length) == 0 &&
                  fork_svg_spawn(&child, input, output, memory, task, svg->scale) == 0;
    close(input);
    if (spawned) return fork_svg_wait(child, milliseconds);
    vips_error("svg", "no process to draw in");
    return -1;
}

// One request asks for the size of the same file three times, on more than one thread, and each
// answer takes a child 30 ms.
#define FORK_SVG_KNOWN_SIZES 16
#define FORK_SVG_DIGEST_BYTES 32

struct fork_svg_known_size {
    uint8_t digest[FORK_SVG_DIGEST_BYTES];
    double scale;
    struct fork_svg_size size;
};

static struct {
    GMutex lock;
    struct fork_svg_known_size sizes[FORK_SVG_KNOWN_SIZES];
    unsigned int next;
} fork_svg_known;

static void fork_svg_digest(const struct fork_svg *svg, uint8_t *digest) {
    gsize length = FORK_SVG_DIGEST_BYTES;
    GChecksum *checksum = g_checksum_new(G_CHECKSUM_SHA256);
    for (size_t offset = 0; offset < svg->length; offset += INT_MAX) {
        g_checksum_update(
            checksum, (const guchar *)svg->data + offset,
            (gssize)FFMIN(svg->length - offset, INT_MAX));
    }
    g_checksum_get_digest(checksum, digest, &length);
    g_checksum_free(checksum);
}

static int fork_svg_known_size(struct fork_svg *svg, const uint8_t *digest) {
    int found = 0;
    g_mutex_lock(&fork_svg_known.lock);
    for (int i = 0; i < FORK_SVG_KNOWN_SIZES && !found; i++) {
        const struct fork_svg_known_size *known = &fork_svg_known.sizes[i];
        if (known->size.width > 0 && known->scale == svg->scale &&
            memcmp(known->digest, digest, FORK_SVG_DIGEST_BYTES) == 0) {
            svg->size = known->size;
            found = 1;
        }
    }
    g_mutex_unlock(&fork_svg_known.lock);
    return found;
}

static void fork_svg_remember_size(const struct fork_svg *svg, const uint8_t *digest) {
    g_mutex_lock(&fork_svg_known.lock);
    struct fork_svg_known_size *known =
        &fork_svg_known.sizes[fork_svg_known.next++ % FORK_SVG_KNOWN_SIZES];
    memcpy(known->digest, digest, FORK_SVG_DIGEST_BYTES);
    known->scale = svg->scale;
    known->size = svg->size;
    g_mutex_unlock(&fork_svg_known.lock);
}

static int fork_svg_read_size(struct fork_svg *svg) {
    uint8_t digest[FORK_SVG_DIGEST_BYTES];
    fork_svg_digest(svg, digest);
    if (fork_svg_known_size(svg, digest)) return 0;
    int output = fork_svg_shared_memory(FORK_SVG_PIXELS);
    if (output < 0) return -1;
    int result = fork_svg_child_output(svg, FORK_SVG_READ_SIZE, FORK_SVG_MEMORY, output);
    if (result == 0 && pread(output, &svg->size, sizeof(svg->size), 0) !=
        (ssize_t)sizeof(svg->size)) result = -1;
    close(output);
    if (result == 0 && (svg->size.width <= 0 || svg->size.height <= 0 ||
        svg->size.width > FORK_SVG_MAX_SIDE || svg->size.height > FORK_SVG_MAX_SIDE)) {
        vips_error("svg", "no size to draw at");
        result = -1;
    }
    if (result == 0) fork_svg_remember_size(svg, digest);
    return result;
}

static int fork_svg_draw(struct fork_svg *svg) {
    size_t length = FORK_SVG_PIXELS +
        (size_t)svg->size.width * (size_t)svg->size.height * FORK_SVG_BANDS;
    int output = fork_svg_shared_memory(length);
    if (output < 0) return -1;
    int result = fork_svg_child_output(svg, FORK_SVG_DRAW, FORK_SVG_MEMORY, output);
    if (result != 0 && fluxer_fork_job_memory_age_ms(svg->job) < FORK_SVG_JOB_MS &&
        fluxer_fork_job_memory_more(svg->job, FORK_SVG_MORE_MEMORY - FORK_SVG_MEMORY) == 0) {
        // A child that ran out of memory ends in many ways, so any other failure is tried again too.
        result = fork_svg_child_output(svg, FORK_SVG_DRAW, FORK_SVG_MORE_MEMORY, output);
    }
    if (result == 0) {
        void *pixels = mmap(NULL, length, PROT_READ, MAP_SHARED, output, 0);
        if (pixels == MAP_FAILED) {
            result = -1;
        } else {
            svg->output = pixels;
            svg->output_length = length;
        }
    }
    close(output);
    return result;
}

static int fork_svg_generate(
    VipsRegion *out, void *sequence, void *a, void *b, gboolean *stop
) {
    (void)sequence;
    (void)b;
    (void)stop;
    struct fork_svg *svg = a;
    g_mutex_lock(&svg->lock);
    if (!svg->tried) {
        svg->tried = 1;
        if (fork_svg_draw(svg) != 0) vips_error("svg", "drawing failed");
    }
    const uint8_t *output = svg->output;
    g_mutex_unlock(&svg->lock);
    if (output == NULL) return -1;
    const VipsRect *part = &out->valid;
    size_t row = (size_t)svg->size.width * FORK_SVG_BANDS;
    for (int y = part->top; y < part->top + part->height; y++) {
        memcpy(
            VIPS_REGION_ADDR(out, part->left, y),
            output + FORK_SVG_PIXELS + (size_t)y * row + (size_t)part->left * FORK_SVG_BANDS,
            (size_t)part->width * FORK_SVG_BANDS);
    }
    return 0;
}

static void fork_svg_free(void *data) {
    struct fork_svg *svg = data;
    if (svg->output != NULL) munmap(svg->output, svg->output_length);
    g_mutex_clear(&svg->lock);
    g_free(svg);
}

VipsImage *fluxer_fork_svg_load(const void *data, size_t length, const char *options) {
    if (data == NULL || length == 0 || options == NULL) return NULL;
    // An SVG has one page, and its loader takes no number of them.
    if (g_str_has_prefix(options, "n=")) {
        vips_error("svg", "no pages");
        return NULL;
    }
    struct fork_svg *svg = g_new0(struct fork_svg, 1);
    svg->data = data;
    svg->length = length;
    const char *scale = strstr(options, "scale=");
    svg->scale = scale == NULL ? 1.0 : g_ascii_strtod(scale + strlen("scale="), NULL);
    svg->job = fluxer_fork_job_memory_current();
    g_mutex_init(&svg->lock);
    if (fork_svg_read_size(svg) != 0) {
        fork_svg_free(svg);
        return NULL;
    }
    VipsImage *image = vips_image_new();
    g_object_set_data_full(G_OBJECT(image), "fork-svg", svg, fork_svg_free);
    vips_image_init_fields(
        image, svg->size.width, svg->size.height, FORK_SVG_BANDS, VIPS_FORMAT_UCHAR,
        VIPS_CODING_NONE, VIPS_INTERPRETATION_sRGB, svg->size.xres, svg->size.yres);
    if (vips_image_pipelinev(image, VIPS_DEMAND_STYLE_ANY, NULL) != 0 ||
        vips_image_generate(image, NULL, fork_svg_generate, NULL, svg, NULL) != 0) {
        g_object_unref(image);
        return NULL;
    }
    return image;
}

#else

// Elsewhere (upstream's development on macOS) it is drawn here, without a limit.
VipsImage *fluxer_fork_svg_load(const void *data, size_t length, const char *options) {
    // safety-lint-ignore[native-decoder-limit]: not on Linux, and so never on a server
    return vips_image_new_from_buffer(data, length, options, NULL);
}

#endif
