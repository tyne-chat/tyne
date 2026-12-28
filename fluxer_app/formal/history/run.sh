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
# The first run also fetches and builds Lean, Veil and its solver: about five minutes and 7 GB.
# Ends with 0 when every result is the expected one, 1 when one is not, and 3 when a check could not run.
#
# LEAN_WORK      where all that and the results go (default: ~/.cache/tyne-lean), in history/
# FORMAL_LIMIT   seconds for one step (default: 2400)
# FORMAL_CPUS    how many processors to use (default: 8)

set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
work="${LEAN_WORK:-$HOME/.cache/tyne-lean}/history"
limit="${FORMAL_LIMIT:-2400}"
image="tyne-app-formal:$(sha256sum <"$here/Dockerfile" | cut -c 1-12)"
rules="pageMustFit pageKeepsNews pageKeepsGone oldPagesDropped placed presentChecks"

say() { printf '%s\n' "$*" >&2; }

running="" judged=""
ended() {
	local status=$?
	[ -z "$running" ] || docker kill "$running" >/dev/null 2>&1 || true
	[ "$status" -eq 0 ] || [ -n "$judged" ] || exit 3
}
trap ended EXIT

# lean NETWORK LOG COMMAND...: in the project's folder. The answer is the command's.
lean() {
	local network="$1" log="$2" status=0
	shift 2
	running="tyne-formal-history-$$"
	timeout "$limit" docker run --rm --name "$running" --memory 16g --memory-swap 16g --cpus "${FORMAL_CPUS:-8}" \
		--user "$(id -u):$(id -g)" --network "$network" -e HOME=/tmp -v "$work/project:/project" -w /project \
		"$image" "$@" >"$log" 2>&1 || status=$?
	docker kill "$running" >/dev/null 2>&1 || true
	running=""
	[ "$status" -ne 124 ] || say "stopped after $limit s; the log is $log"
	return "$status"
}

prepare() {
	local file
	mkdir -p "$work/project"
	if ! docker image inspect "$image" >/dev/null 2>&1; then
		say "building $image"
		docker buildx build --load -t "$image" - <"$here/Dockerfile" >&2
	fi
	for file in lakefile.toml lake-manifest.json lean-toolchain History.lean Runs.lean; do
		cmp -s "$here/$file" "$work/project/$file" || cp "$here/$file" "$work/project/$file"
	done
	if ! cmp -s "$here/lake-manifest.json" "$work/ready"; then
		say "fetching and building Veil; the log is $work/veil.log"
		lean bridge "$work/veil.log" lake build Veil || { tail -n 20 "$work/veil.log" >&2 && exit 3; }
		cp "$here/lake-manifest.json" "$work/ready"
	fi
}

wrong=0
# verdict NAME EXPECTED GOT DETAIL LOG
verdict() {
	if [ "$2" = "$3" ]; then
		printf 'as expected  %-20s %-15s %s\n' "$1" "$3" "$4"
	else
		printf 'UNEXPECTED   %-20s %-15s %s; expected %s. The end of %s:\n' "$1" "$3" "$4" "$2" "$5"
		tail -n 40 "$5" 2>/dev/null || true
		wrong=1
	fi
}

# proved NAME LOG STATUS: every step keeps every theorem and invariant, as Veil's list says
proved() {
	local holds fails got=pass
	holds="$(grep -c '✅' "$2" || true)"
	fails="$(grep -cE '❌|❓' "$2" || true)"
	[ "$fails" -eq 0 ] || got=fail
	[ "$got" != pass ] || { [ "$3" -eq 0 ] && [ "$holds" -gt 0 ]; } || got=broken
	verdict "$1" pass "$got" "$holds of $((holds + fails)) conditions hold" "$2"
}

proof() {
	local status=0
	lean none "$work/proof.log" lake build History || status=$?
	proved proof "$work/proof.log" "$status"
}

# Lean checks the solver's proofs too, and every theorem may use Lean's three usual axioms and nothing else:
# `sorry`, which is what a believed answer is, would be one more.
kernel() {
	local log="$work/kernel.log" status=0
	{
		sed -e 's/^set_option veil\.smt\.trust true$/set_option veil.smt.trust false/' \
			-e 's/^#gen_executable$/#gen_theorems/' "$here/History.lean"
		cat <<-'END'

			open Lean Elab Command in
			run_cmd do
			  let mut (count, axioms) := (0, ({} : NameSet))
			  for (name, info) in (← getEnv).constants.map₂.toList do
			    if (`History).isPrefixOf name && !name.isInternalDetail then
			      if let .thmInfo _ := info then
			        count := count + 1
			        for one in ← liftCoreM (collectAxioms name) do axioms := axioms.insert one
			  IO.println s!"{count} theorems use {axioms.toList.mergeSort (·.toString ≤ ·.toString)}"
		END
	} >"$work/project/Kernel.lean"
	lean none "$log" lake build Kernel || status=$?
	grep -qE '(^|[^0-9])[1-9][0-9]* theorems use \[Classical\.choice, Quot\.sound, propext\]$' "$log" || status=1
	proved kernel "$log" "$status"
}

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
		lean none "$log" lake env lean Questions.lean || true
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
	if lean none "$log" lake env lean --run Runs.lean "$@" recording.txt; then
		got="$(sed -n '1s/:.*//p' "$log")"
		detail="$(sed -n '1s/^[a-z-]*: //p' "$log")"
	fi
	rm -f "$work/project/recording.txt"
	verdict "$name" "$expected" "$got" "$detail" "$log"
}

built() { lean none "$work/proof.log" lake build History || { tail -n 20 "$work/proof.log" >&2 && exit 3; }; }

examples() {
	local file
	built
	for file in "$here"/recorded/*.txt; do
		check_runs "$(basename "$file" .txt)" "$(sed -n 's/^# expect: //p' "$file")" "$file"
	done
}

# One run at a time: the folder is shared.
mkdir -p "$work"
if command -v flock >/dev/null; then
	exec 9>"$work/lock"
	flock -n 9 || { say "waiting for another run in $work"; flock 9; }
fi

case "${1:-all}" in
all) prepare; proof; questions; examples ;;
proof) prepare; proof ;;
kernel) prepare; kernel ;;
questions) shift; prepare; questions "$@" ;;
examples) prepare; examples ;;
runs)
	shift
	without=()
	while [ "${1:-}" = --without ]; do without+=("$1" "${2:?which rule?}") && shift 2; done
	[ "$#" -gt 0 ] || { say "which file?" && judged=1 && exit 2; }
	prepare
	built
	for file in "$@"; do check_runs "$(basename "$file" .txt)" pass "$(realpath "$file")" "${without[@]}"; done
	;;
story) cat "$work/${2:?a question that run.sh questions has asked}.out" ;;
*)
	sed -n '3,22s/^# \{0,1\}//p' "${BASH_SOURCE[0]}"
	judged=1
	exit 2
	;;
esac
judged=1
exit "$wrong"
