// SPDX-License-Identifier: AGPL-3.0-or-later

#include "native_shim_internal.h"

#include <libheif/heif_items.h>

// Fork: hands every coded picture of a HEIC or AVIF to `item`, for its sequence header
// (media_process/fork_heif_coding.rs). 0 when there were no others.

typedef void (*fluxer_fork_heif_item)(void *opaque, int is_hevc, const uint8_t *data, size_t length);

int fluxer_fork_heif_coded_items(
    const void *data, size_t length, fluxer_fork_heif_item item, void *opaque);

// Items may share their bytes in a broken or malicious file, and libheif copies them for each.
#define FORK_HEIF_MOST_COPIES 4
// No job has reserved memory for this look at a file. The tables that fork_heif_tables.c knows are
// far smaller than this, which is for one that it does not know.
#define FORK_HEIF_MOST_TABLE_BYTES ((uint64_t)16 << 20)

int fluxer_fork_heif_coded_items(
    const void *data, size_t length, fluxer_fork_heif_item item, void *opaque
) {
    if (data == NULL || length == 0 || item == NULL) return -1;
    struct heif_context *context = heif_context_alloc();
    if (context == NULL) return -1;
    int result = -1;
    heif_item_id *ids = NULL;
    struct heif_security_limits *limits = heif_context_get_security_limits(context);
    if (limits != NULL && limits->version >= 1) {
        limits->max_memory_block_size = FORK_HEIF_MOST_TABLE_BYTES;
    }
    // safety-lint-ignore[native-decoder-limit]: reads the boxes alone, with no table larger than that, and decodes nothing
    struct heif_error error = heif_context_read_from_memory_without_copy(
        context, data, length, NULL);
    int count = error.code == heif_error_Ok ? heif_context_get_number_of_items(context) : 0;
    if (count > 0) ids = calloc((size_t)count, sizeof(*ids));
    if (ids != NULL) {
        result = 0;
        count = heif_context_get_list_of_item_IDs(context, ids, count);
    }
    size_t copied = 0;
    for (int i = 0; i < count && result == 0; i++) {
        uint32_t type = heif_item_get_item_type(context, ids[i]);
        int is_hevc = type == heif_fourcc('h', 'v', 'c', '1');
        if (!is_hevc && type != heif_fourcc('a', 'v', '0', '1')) continue;
        uint8_t *picture = NULL;
        size_t picture_length = 0;
        error = heif_item_get_item_data(context, ids[i], NULL, &picture, &picture_length);
        copied += picture_length;
        if (error.code == heif_error_Ok && picture != NULL && picture_length > 0) {
            item(opaque, is_hevc, picture, picture_length);
        }
        if (picture != NULL) heif_release_item_data(context, &picture);
        if (copied / FORK_HEIF_MOST_COPIES > length) result = -1;
    }
    free(ids);
    heif_context_free(context);
    return result;
}
