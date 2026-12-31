// SPDX-License-Identifier: AGPL-3.0-or-later

#pragma once

#include <libswscale/swscale.h>

// Fork: the filter for a frame that is scaled in the same step as it becomes RGBA. Stills are made
// that way (server/transform/execution.rs), and upstream's fast bilinear filter looks at two
// source pixels for each one it writes, which leaves a small picture of a large frame jagged. The
// others look at all of them. swscale has room for 256 source rows per output row: a bicubic
// filter reaches four times the ratio, an area filter once.
static inline int fluxer_fork_scaling_filter(
    int source_width,
    int source_height,
    int output_width,
    int output_height
) {
    if (source_width <= output_width && source_height <= output_height) return SWS_FAST_BILINEAR;
    int across = source_width / FFMAX(output_width, 1);
    int down = source_height / FFMAX(output_height, 1);
    int ratio = FFMAX(across, down);
    if (ratio < 60) return SWS_BICUBIC;
    return ratio < 250 ? SWS_AREA : SWS_FAST_BILINEAR;
}
