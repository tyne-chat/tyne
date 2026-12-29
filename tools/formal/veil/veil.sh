#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# Runs models written in Veil (https://github.com/verse-lab/veil), which is Lean 4 with a language like TLA+'s.
# docs/veil.md says how. Needs Docker and Python.
#
#   veil.sh new folder Name             starts a model: the files that Lake needs, and a small Name.lean that holds
#   veil.sh proof folder/Name.lean      does every step keep every theorem and invariant?
#   veil.sh kernel folder/Name.lean     the same, but nothing the solver says is believed
#   veil.sh ask folder/File.lean        what does this file say? For #model_check, #updr and experiments
#
# A model's folder is an ordinary Lake project, with versions of its own in lean-toolchain, lakefile.toml and
# lake-manifest.json, so an editor with Lean opens it as it is. Veil itself is built once for each set of versions, about
# five minutes and 7 GB with Lean, and all models with these versions share it.
# Ends with 0 when all is well, 1 when it is not, and 3 when a check could not run.
#
# model.sh goes on from this file, for a model with questions and recorded runs.
#
# LEAN_WORK      where Veil and the results go (default: ~/.cache/tyne-lean), in veil/<versions>/<model>/
# FORMAL_LIMIT   seconds for one step (default: 2400)
# FORMAL_CPUS    how many processors to use (default: 8)
# FORMAL_PARTS   how many parts to do `kernel` in, one after the other, when 16 GB are not enough for all (default: 1)

set -euo pipefail

veil_here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
veil_work="${LEAN_WORK:-$HOME/.cache/tyne-lean}/veil"
veil_image="tyne-veil:$(sha256sum <"$veil_here/Dockerfile" | cut -c 1-12)"
limit="${FORMAL_LIMIT:-2400}"

say() { printf '%s\n' "$*" >&2; }

running="" judged=""
ended() {
	local status=$?
	[ -z "$running" ] || docker kill "$running" >/dev/null 2>&1 || true
	[ "$status" -eq 0 ] || [ -n "$judged" ] || exit 3
}
trap ended EXIT

# in_project NETWORK LOG PROJECT COMMAND...: in that project's folder below $versions. The answer is the command's.
in_project() {
	local network="$1" log="$2" project="$3" status=0
	shift 3
	running="tyne-formal-veil-$$"
	# --init: Lake as the container's first process would not hear that its time is up.
	timeout "$limit" docker run --rm --init --name "$running" --memory 16g --memory-swap 16g --cpus "${FORMAL_CPUS:-8}" \
		--user "$(id -u):$(id -g)" --network "$network" -e HOME=/tmp -v "$versions:/veil" -w "/veil/$project" \
		"$veil_image" "$@" >"$log" 2>&1 || status=$?
	docker kill "$running" >/dev/null 2>&1 || true
	running=""
	[ "$status" -ne 124 ] || say "stopped after $limit s; the log is $log"
	return "$status"
}

# lean LOG COMMAND...: in the model's folder, without a network.
lean() {
	local log="$1"
	shift
	in_project none "$log" "$model/project" "$@"
}

update() { cmp -s - "$1" <<<"$2" || printf '%s\n' "$2" >"$1"; }

# prepare FOLDER: builds what is not there yet, and copies the model. Sets `work`, where its results go.
prepare() {
	local folder file lean_version
	folder="$(cd "$1" && pwd -P)"
	for file in lean-toolchain lakefile.toml lake-manifest.json; do
		[ -f "$folder/$file" ] || { say "$folder has no $file: veil.sh new starts a model"; exit 3; }
	done
	lean_version="$(sed 's/.*://' "$folder/lean-toolchain")"
	grep -q "/download/$lean_version/" "$veil_here/Dockerfile" ||
		{ say "$folder wants Lean $lean_version, and $veil_here/Dockerfile has another"; exit 3; }
	model="$(sed -n '1s/^name = "\([a-z0-9-]*\)"$/\1/p' "$folder/lakefile.toml")"
	[ -n "$model" ] && [ "$model" != base ] ||
		{ say "The first line of $folder/lakefile.toml must be the model's name, in small letters"; exit 3; }
	versions="$veil_work/$( (cat "$veil_here/Dockerfile" && python3 -I -c '
import json, sys
print(json.dumps(json.load(open(sys.argv[1]))["packages"], sort_keys=True))' "$folder/lake-manifest.json") | sha256sum | cut -c 1-12)"
	work="$versions/$model"
	mkdir -p "$versions/base" "$work/project"

	# One run at a time: the folders are shared, and a proof takes much of the machine.
	if command -v flock >/dev/null; then
		exec 9>"$veil_work/lock"
		flock -n 9 || { say "waiting for another run in $veil_work"; flock 9; }
	fi
	if ! docker image inspect "$veil_image" >/dev/null 2>&1; then
		say "building $veil_image"
		docker buildx build --load -t "$veil_image" - <"$veil_here/Dockerfile" >&2
	fi
	if [ ! -f "$versions/ready" ]; then
		say "fetching and building Veil; the log is $versions/veil.log"
		cp "$folder/lean-toolchain" "$folder/lake-manifest.json" "$versions/base/"
		printf 'name = "base"\n\n%s\n' "$(sed -n '/^\[\[require\]\]$/,/^$/p' "$folder/lakefile.toml")" >"$versions/base/lakefile.toml"
		in_project bridge "$versions/veil.log" base lake build Veil || { tail -n 20 "$versions/veil.log" >&2 && exit 3; }
		touch "$versions/ready"
	fi

	for file in "$veil_here/Recorded.lean" "$folder"/*.lean "$folder/lean-toolchain"; do
		cmp -s "$file" "$work/project/$(basename "$file")" || cp "$file" "$work/project/"
	done
	update "$work/project/lakefile.toml" "$(sed '1a packagesDir = "../../base/.lake/packages"' "$folder/lakefile.toml")

# For Runs.lean.
[[lean_lib]]
name = \"Recorded\"

# Written by veil.sh kernel and veil.sh ask.
[[lean_lib]]
name = \"Kernel\"

[[lean_lib]]
name = \"Scratch\""
	update "$work/project/lake-manifest.json" \
		"$(sed 's#"packagesDir": "[^"]*"#"packagesDir": "../../base/.lake/packages"#' "$folder/lake-manifest.json")"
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

# proof NAME: of NAME.lean, in which the Veil module is NAME too
proof() {
	local status=0
	lean "$work/proof.log" lake build "$1" || status=$?
	proved proof "$work/proof.log" "$status"
}

# kernel NAME: Lean checks the solver's proofs too, and every theorem may use Lean's three usual axioms and nothing
# else: `sorry`, which is what a believed answer is, would be one more. Lean keeps all these proofs in memory, so a large
# model needs several parts, each with the conditions of some of the actions.
kernel() {
	local log="$work/kernel.log" parts="${FORMAL_PARTS:-1}" part status=0
	: >"$log"
	for ((part = 0; part < parts; part++)); do
		{
			sed -e 's/^set_option veil\.smt\.trust true$/set_option veil.smt.trust false/' \
				-e "s/^#check_invariants$/#check_part/" -e '/^#gen_executable$/d' "$work/project/$1.lean" |
				python3 -I -c '
import sys
print(sys.stdin.read().replace("#check_part", """open Lean Elab Command Veil in
run_cmd do
  let mod ← getCurrentModule
  let _ ← mod.ensureVerificationSpec (← getRef)
  let names := mod.procedures.toList.map (·.name)
  let mine : VCMetadata → Bool
    | .induction condition => names.idxOf condition.action %% %s == %s
    | .trace _ => false
  let results ← Verifier.waitFilteredSync mine
  logInfo (← Verifier.formatVerificationResults results)
  Verifier.addProvenTheoremsInDependencyOrder mine""" % (sys.argv[1], sys.argv[2])))' "$parts" "$part"
			cat <<-END

				open Lean Elab Command in
				run_cmd do
				  let mut (count, axioms) := (0, ({} : NameSet))
				  for (name, info) in (← getEnv).constants.map₂.toList do
				    if (\`$1).isPrefixOf name && !name.isInternalDetail then
				      if let .thmInfo _ := info then
				        count := count + 1
				        for one in ← liftCoreM (collectAxioms name) do axioms := axioms.insert one
				  IO.println s!"{count} theorems use {axioms.toList.mergeSort (·.toString ≤ ·.toString)}"
			END
		} >"$work/project/Kernel.lean"
		lean "$log.part" lake build Kernel || status=$?
		[ "$status" -ne 124 ] || break
		grep -qE '(^|[^0-9])[1-9][0-9]* theorems use \[Classical\.choice, Quot\.sound, propext\]$' "$log.part" || status=1
		cat "$log.part" >>"$log"
		rm "$log.part"
	done
	proved kernel "$log" "$status"
}

# start FOLDER NAME: a model with the versions of the one that is there already
start() {
	local from="$veil_here/../../../fluxer_app/formal/history" small file
	grep -qxE '[A-Z][A-Za-z0-9]*' <<<"$2" && [[ "$2" != Kernel && "$2" != Scratch ]] || { say "A name is like History: a capital letter first"; exit 2; }
	small="$(tr '[:upper:]' '[:lower:]' <<<"$2")"
	mkdir -p "$1"
	for file in lean-toolchain lakefile.toml lake-manifest.json .gitignore "$2.lean"; do
		[ ! -e "$1/$file" ] || { say "$1/$file is there already"; exit 2; }
	done
	cp "$from/lean-toolchain" "$1/"
	sed "s/\"History\"/\"$2\"/g; s/\"history\"/\"$small\"/" "$from/lakefile.toml" >"$1/lakefile.toml"
	sed "s/\"name\": \"history\"/\"name\": \"$small\"/" "$from/lake-manifest.json" >"$1/lake-manifest.json"
	printf '# An editor with Lean builds here; veil.sh does not.\n.lake/\n' >"$1/.gitignore"
	sed "s/NAME/$2/g" "$veil_here/Start.lean" >"$1/$2.lean"
	say "Now edit $1/$2.lean, and ask: tools/formal/veil/veil.sh proof $1/$2.lean"
}

# Sourced by model.sh, which goes on from here.
[ "${BASH_SOURCE[0]}" = "$0" ] || return 0

usage() {
	sed -n '4,26s/^# \{0,1\}//p' "${BASH_SOURCE[0]}"
	exit 2
}

judged=1
[ "$#" -ge 2 ] && { [ "$#" -eq 2 ] || [ "$1" = new ]; } || usage
what="$1" file="$2"
shift 2
case "$what" in
new)
	[ "$#" -eq 1 ] || usage
	start "$file" "$1"
	;;
proof | kernel | ask)
	[ -f "$file" ] || { say "no such file: $file"; exit 2; }
	judged=""
	prepare "$(dirname "$file")"
	case "$what" in
	proof) proof "$(basename "$file" .lean)" ;;
	kernel) kernel "$(basename "$file" .lean)" ;;
	ask)
		cp "$file" "$work/project/Scratch.lean"
		lean "$work/ask.log" lake build Scratch || wrong=1
		cat "$work/ask.log"
		;;
	esac
	judged=1
	;;
*) usage ;;
esac
exit "$wrong"
