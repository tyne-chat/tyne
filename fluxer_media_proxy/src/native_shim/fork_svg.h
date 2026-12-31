// SPDX-License-Identifier: AGPL-3.0-or-later

#pragma once

#include <stddef.h>
#include <vips/vips.h>

// The least that libvips takes.
#define FLUXER_FORK_SVG_LEAST_SCALE 0.001

// Fork: SVG is drawn in a process of its own (fork_svg.c).
int fluxer_fork_svg_is(const void *data, size_t length);
VipsImage *fluxer_fork_svg_load(const void *data, size_t length, const char *options);
