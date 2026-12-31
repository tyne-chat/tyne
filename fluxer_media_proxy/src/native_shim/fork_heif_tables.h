// SPDX-License-Identifier: AGPL-3.0-or-later

#ifndef FLUXER_FORK_HEIF_TABLES_H
#define FLUXER_FORK_HEIF_TABLES_H

// 0 when a HEIF or AVIF file says that one of its tables is longer than any that is read here.
int fluxer_fork_heif_tables_fit(const uint8_t *data, size_t len);

#endif
