#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# Checks the model of a channel's history, in Veil (Lean 4), and compares recorded runs of the web app with it
# (README.md). Needs Docker and Python; every step runs in a container with a memory and a time limit.
#
#   run.sh                           proof, questions and examples: about eight minutes
#   run.sh proof                     do the theorems hold, for any number of messages? two minutes
#   run.sh kernel                    the same, but nothing the solver says is believed: six minutes
#   run.sh questions [name...]       does each rule still matter? (questions.txt) six minutes
#   run.sh story name                the steps that led to that question's failure
#   run.sh runs [--without rule]... file...   does the model allow these recorded runs?
#   run.sh examples                  those in recorded/
#
# The first run also builds Veil (tools/formal/veil/veil.sh, which this script goes on from): five minutes and 7 GB.
# Ends with 0 when every result is the expected one, 1 when one is not, and 3 when a check could not run.
#
# LEAN_WORK      where all that and the results go (default: ~/.cache/tyne-lean), in veil/<versions>/history/
# FORMAL_LIMIT   seconds for one step (default: 2400)
# FORMAL_CPUS    how many processors to use (default: 8)

set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
. "$here/../../../tools/formal/veil/veil.sh"
rules="pageMustFit pageKeepsNews pageKeepsGone oldPagesDropped placed presentChecks"

listed() { grep -v '^#' "$here/questions.txt"; }

# The model with these questions in place of the proof: one file for all of them takes much less than one for each.
ask() {
	local name expected messages requests off depth rule sep
	sed -e '/^-- the app as it is\./d; /^assumption \[rules\]/d' -e '/^\/-! ## Why they hold -\/$/,$d' "$here/History.lean"
	[ "$1" != reached ] ||
		echo 'safety [reached] ¬ (ready ∧ (∃ x, above x) ∧ (∃ x, shown x) ∧ ∃ x, below x)'
	printf '\n#gen_spec\n'
	for name in "$@"; do
		read -r _ expected messages requests off depth < <(listed | grep "^$name ")
		printf '\n#model_check compiled { msg := Fin %s, req := Fin %s } {' "$messages" "$requests"
		sep=' '
		for rule in $rules; do
			printf '%s%s := %s' "$sep" "$rule" "$([ "$rule" = "$off" ] && echo false || echo true)"
			sep=', '
		done
		printf ' }%s\n' "${depth:+ (maxDepth := $depth)}"
	done
	printf '\nend History\n'
}

questions() {
	local log name got detail together=() groups=() group
	[ "$#" -gt 0 ] || set -- $(listed | cut -d ' ' -f 1)
	for name in "$@"; do
		listed | grep -q "^$name " || { say "no such question: $name" && judged=1 && exit 2; }
		if [ "$name" = reached ]; then groups+=(reached); else together+=("$name"); fi
	done
	[ "${#together[@]}" -eq 0 ] || groups=("${together[*]}" "${groups[@]}")
	for group in "${groups[@]}"; do
		log="$work/questions.log"
		[ "$group" != reached ] || log="$work/reached.log"
		ask $group >"$work/project/Questions.lean"
		lean "$log" lake env lean Questions.lean || true
		while read -r name got detail; do
			verdict "$name" "$(listed | sed -n "s/^$name  *\([a-z_]*\) .*/\1/p")" "$got" "$detail" \
				"$work/$name.out"
		done < <(paste -d ' ' <(tr ' ' '\n' <<<"$group") <(python3 -I "$here/tell.py" "$log" "$work" $group))
	done
}

# check_runs NAME EXPECTED FILE [--without RULE]...
check_runs() {
	local name="$1" expected="$2" file="$3" log="$work/runs.log" got=broken detail=""
	shift 3
	cp "$file" "$work/project/recording.txt"
	if lean "$log" lake env lean --run Runs.lean "$@" recording.txt; then
		got="$(sed -n '1s/:.*//p' "$log")"
		detail="$(sed -n '1s/^[a-z-]*: //p' "$log")"
	fi
	rm -f "$work/project/recording.txt"
	verdict "$name" "$expected" "$got" "$detail" "$log"
}

built() { lean "$work/proof.log" lake build History || { tail -n 20 "$work/proof.log" >&2 && exit 3; }; }

examples() {
	local file
	built
	for file in "$here"/recorded/*.txt; do
		check_runs "$(basename "$file" .txt)" "$(sed -n 's/^# expect: //p' "$file")" "$file"
	done
}

case "${1:-all}" in
all) prepare "$here"; proof History; questions; examples ;;
proof) prepare "$here"; proof History ;;
kernel) prepare "$here"; kernel History ;;
questions) shift; prepare "$here"; questions "$@" ;;
examples) prepare "$here"; examples ;;
runs)
	shift
	without=()
	while [ "${1:-}" = --without ]; do without+=("$1" "${2:?which rule?}") && shift 2; done
	[ "$#" -gt 0 ] || { say "which file?" && judged=1 && exit 2; }
	prepare "$here"
	built
	for file in "$@"; do check_runs "$(basename "$file" .txt)" pass "$(realpath "$file")" "${without[@]}"; done
	;;
story) prepare "$here"; cat "$work/${2:?a question that run.sh questions has asked}.out" ;;
*)
	sed -n '3,22s/^# \{0,1\}//p' "${BASH_SOURCE[0]}"
	judged=1
	exit 2
	;;
esac
judged=1
exit "$wrong"
