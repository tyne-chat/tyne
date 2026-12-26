#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# The Lean model of the persona matcher (README.md).
#
#   run.sh                       checks the proofs, and that the committed table of cases is the model's
#   run.sh write [copy]          writes the table, and a copy of it to the file named
#   run.sh random seed count     prints that many random cases, for the tests of both apps
#
# Uses `lake` when the version in lean-toolchain is installed (elan), and otherwise fetches that version into
# LEAN_WORK (default: ~/.cache/tyne-lean): 1 GB to download, 3.6 GB on disk. A run takes a few seconds.
# Ends with 0 when all is well, 1 when a proof or the table is not, and 3 when it could not run.

set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
table="$here/../src/domains/persona/tests/PersonaMatcher.cases.jsonl"
work="${LEAN_WORK:-$HOME/.cache/tyne-lean}"
version="$(sed 's/.*:v//' "$here/lean-toolchain")"
sha256=989267d989e6fa830df3106dc5fccddc97abf63e3ad9e19e697f47df62e5094c

say() { printf '%s\n' "$*" >&2; }

toolchain() {
	if lean --version 2>/dev/null | grep -q "version $version,"; then return; fi
	local folder="lean-$version-linux"
	if [ ! -x "$work/$folder/bin/lake" ]; then
		[ "$(uname -sm)" = "Linux x86_64" ] || { say "Install Lean $version with elan, then run this again."; exit 3; }
		say "Fetching Lean $version (1 GB)"
		mkdir -p "$work"
		parts="$(mktemp -d "$work/fetch.XXXXXX")"
		trap 'rm -rf "$parts"' EXIT
		curl -fsSL --max-time 1800 -o "$parts/lean.zip" \
			"https://github.com/leanprover/lean4/releases/download/v$version/$folder.zip" || exit 3
		echo "$sha256  $parts/lean.zip" | sha256sum -c --quiet || { say "The download is not the file expected."; exit 3; }
		unzip -q "$parts/lean.zip" -d "$parts" || exit 3
		rm -rf "${work:?}/$folder"
		mv "$parts/$folder" "$work/$folder"
	fi
	PATH="$work/$folder/bin:$PATH"
}

build() {
	(cd "$here" && timeout 600 lake build --wfail >&2) || { say "The proofs do not hold, or the model does not compile."; exit 1; }
}

# Every theorem may use Lean's three usual axioms and nothing else: `sorry` is one more.
axioms() {
	local names said
	names="$(sed -n 's/^theorem \([A-Za-z_]*\).*/\1/p' "$here/PersonaMatcher/Proofs.lean")"
	said="$( (echo "import PersonaMatcher"; for name in $names; do echo "#print axioms PersonaMatcher.$name"; done) |
		(cd "$here" && timeout 300 lake env lean --stdin) | tr '\n' ' ')" || { say "$said"; exit 1; }
	if [ -n "$(sed "s/'[^']*' depends on axioms: \[//g; s/'[^']*' does not depend on any axioms//g" <<<"$said" |
		tr -d '],' | tr ' ' '\n' | grep -vxE 'propext|Classical\.choice|Quot\.sound|' || true)" ]; then
		say "A proof rests on more than Lean's usual axioms: $said"
		exit 1
	fi
	say "$(wc -w <<<"$names") theorems hold."
}

cases() { (cd "$here" && .lake/build/bin/cases "$@"); }

toolchain
case "${1:-check}" in
check)
	build
	axioms
	cases | diff -q - "$table" >/dev/null || { say "The table of cases is not the model's: run.sh write"; exit 1; }
	say "The table of cases is the model's: $(grep -c '"text"' "$table") cases."
	;;
write)
	build
	axioms
	cases >"$table"
	[ $# -lt 2 ] || cp "$table" "$2"
	;;
random)
	[ $# -eq 3 ] || { say "run.sh random seed count"; exit 3; }
	build
	cases "$2" "$3"
	;;
*)
	sed -n '3,15p' "${BASH_SOURCE[0]}" >&2
	exit 3
	;;
esac
