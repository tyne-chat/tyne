// SPDX-License-Identifier: AGPL-3.0-or-later

#include "native_shim_internal.h"

// Fork: libheif makes room for these tables by the count in front of them, before it reads them
// and wherever in the file they are. fluxer_bmff_sample_tables_validate looks at two of them, in
// the place where they belong, and has the same limit.

#define FORK_HEIF_MOST_TABLE_ENTRIES 65536u

static uint32_t fork_read_u32(const uint8_t *data) {
    return (uint32_t)data[0] << 24 | (uint32_t)data[1] << 16 | (uint32_t)data[2] << 8 | data[3];
}

static int fork_table_is_too_long(const uint8_t *box, size_t left) {
    static const struct {
        char type[5];
        size_t count_offset;
    } tables[] = {
        {"stts", 12}, {"ctts", 12}, {"stsc", 12}, {"stsz", 16}, {"saiz", 13}, {"saio", 12},
    };
    for (size_t i = 0; i < sizeof(tables) / sizeof(*tables); i++) {
        if (memcmp(box + 4, tables[i].type, 4) != 0) continue;
        size_t count_offset = tables[i].count_offset;
        // What the sizes belong to may be in front of them.
        if (memcmp(box + 4, "sai", 3) == 0 && left > 11 && (box[11] & 1) != 0) count_offset += 8;
        uint32_t size = fork_read_u32(box);
        int is_box = size < 2 || (size >= 8 && size <= left);
        return is_box && left >= count_offset + 4 &&
               fork_read_u32(box + count_offset) > FORK_HEIF_MOST_TABLE_ENTRIES;
    }
    return 0;
}

static int fork_tables_fit_in(const uint8_t *data, size_t start, size_t end, size_t len) {
    for (size_t at = start; at + 8 <= end; at++) {
        if ((data[at + 4] == 's' || data[at + 4] == 'c') &&
            fork_table_is_too_long(data + at, len - at)) {
            return 0;
        }
    }
    return 1;
}

int fluxer_fork_heif_tables_fit(const uint8_t *data, size_t len) {
    size_t at = 0;
    while (len - at >= 8) {
        uint64_t size = fork_read_u32(data + at);
        if (size == 1 && len - at >= 16) {
            size = (uint64_t)fork_read_u32(data + at + 8) << 32 | fork_read_u32(data + at + 12);
        }
        size_t left = len - at;
        size_t box = size < 8 || size > left ? left : (size_t)size;
        // The pictures themselves can be any bytes.
        if (memcmp(data + at + 4, "mdat", 4) != 0 && !fork_tables_fit_in(data, at, at + box, len)) {
            return 0;
        }
        at += box;
    }
    return 1;
}
