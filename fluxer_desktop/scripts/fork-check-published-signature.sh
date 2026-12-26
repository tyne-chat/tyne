#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later

# Fork: downloads a published release's SHA256SUMS.txt and its signature from the public address, as
# installed apps do, and checks the signature and, if a file is given, that the list is that file.
# The release workflow runs it after publishing. Adding the macOS build replaces both files, and for a
# moment GitHub still hands out the old list, an old and a new file together, or none
# (tyne-chat/tyne#1384). So it tries again for about five minutes and fails only if they stay wrong.
#
#   scripts/fork-check-published-signature.sh <download address> <keys.pem> [<expected SHA256SUMS.txt>]
#
# FORK_CHECK_ATTEMPTS and FORK_CHECK_PAUSE (seconds) change how often it tries, for its test.

set -euo pipefail

if [ "$#" -lt 2 ] || [ "$#" -gt 3 ]; then
	echo "usage: $0 <download address> <keys.pem> [<expected SHA256SUMS.txt>]" >&2
	exit 2
fi
base="$1"
keys="$2"
expected="${3:-}"
attempts="${FORK_CHECK_ATTEMPTS:-30}"
pause="${FORK_CHECK_PAUSE:-10}"
scripts="$(cd "$(dirname "$0")" && pwd)"

if [ -n "$expected" ] && [ ! -r "$expected" ]; then
	echo "$expected cannot be read." >&2
	exit 2
fi

published="$(mktemp -d)"
trap 'rm -rf "$published"' EXIT

check() {
	rm -f "$published"/*
	local file
	for file in SHA256SUMS.txt SHA256SUMS.txt.sig; do
		curl -fsSL --max-time 30 -o "$published/$file" "$base/$file" || return 1
	done
	if [ -n "$expected" ]; then
		cmp "$published/SHA256SUMS.txt" "$expected" || return 1
	fi
	"$scripts/fork-verify-release-signature.sh" "$keys" "$published/SHA256SUMS.txt" "$published/SHA256SUMS.txt.sig"
}

for ((attempt = 1; attempt <= attempts; attempt++)); do
	if check; then
		echo "The published checksums and their signature are right (attempt $attempt)."
		exit 0
	fi
	echo "The published checksums are not right yet (attempt $attempt of $attempts)." >&2
	if [ "$attempt" -lt "$attempts" ]; then
		sleep "$pause"
	fi
done
echo "::error::The published checksums or their signature stayed wrong."
exit 1
