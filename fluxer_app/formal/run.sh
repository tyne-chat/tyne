#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# Checks the TLA+ models of a message on the screen and in lists, and compares recorded runs of the apps with them
# (README.md). Needs Docker; every step runs in a container with a memory and a time limit.
#
#   run.sh tla [configuration...]   the models and the recorded examples, about three minutes; without the long ones
#   run.sh tla long                 those, about a quarter of an hour
#   run.sh runs file...             does the model allow these recorded runs?
#   run.sh story configuration      the steps that lead to that configuration's failure, one line each
#
# Ends with 0 when every result is the expected one, 1 when one is not, and 3 when a check could not run.
#
# FORMAL_WORK    where TLC and the results go (default: ~/.cache/tyne-gateway-formal, shared with the gateway's)
# FORMAL_LIMIT   seconds for one configuration or file (default: 1800)

set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
work="${FORMAL_WORK:-$HOME/.cache/tyne-gateway-formal}"
limit="${FORMAL_LIMIT:-1800}"
out="$work/message"
# TLC's version and Java's are the gateway's.
eval "$(grep -E '^(tla_version|tla_sha256|java_image)=[^ ]+$' "$here/../../fluxer_gateway/formal/run.sh")"
jar="$work/tla2tools-${tla_version:?}.jar"

say() { printf '%s\n' "$*" >&2; }

running="" judged=""
ended() {
	local status=$?
	[ -z "$running" ] || docker kill "$running" >/dev/null 2>&1 || true
	[ "$status" -eq 0 ] || [ -n "$judged" ] || exit 3
}
trap ended EXIT

fetch_tla() {
	mkdir -p "$out"
	[ ! -f "$jar" ] || return 0
	curl -fsSL --retry 3 -o "$jar.part" \
		"https://github.com/tlaplus/tlaplus/releases/download/v$tla_version/tla2tools.jar"
	echo "${tla_sha256:?}  $jar.part" | sha256sum -c - >/dev/null
	mv "$jar.part" "$jar"
}

# tlc MODULE CONFIGURATION WORKERS LOG [TRACES]
tlc() {
	local status=0
	rm -f "$4"
	running="tyne-formal-message-$$"
	timeout "$limit" docker run --rm --name "$running" --memory 6g --memory-swap 6g --cpus "${FORMAL_CPUS:-4}" \
		--user "$(id -u):$(id -g)" --network none -v "$here/tla:/models:ro" -v "$jar:/tla2tools.jar:ro" \
		${5:+-v "$5:/runs.tla:ro"} -w /tmp "${java_image:?}" sh -c '
			cp /models/*.tla /models/*.cfg .
			[ ! -f /runs.tla ] || cp /runs.tla "$(sed -n "s/^-* MODULE \([A-Za-z]*\) .*/\1/p" /runs.tla | head -n 1).tla"
			exec java -Xss64m -XX:+UseParallelGC -Xmx4g -cp /tla2tools.jar tlc2.TLC -workers "$3" -metadir states \
				-config "$2.cfg" "$1.tla"' sh "$1" "$2" "$3" >"$4" 2>&1 || status=$?
	docker kill "$running" >/dev/null 2>&1 || true
	running=""
	[ "$status" -ne 124 ] || say "$2: stopped after $limit s"
}

wrong=0
# verdict NAME EXPECTED GOT DETAIL LOG
verdict() {
	if [ "$2" = "$3" ]; then
		printf 'as expected  %-24s %-14s %s\n' "$1" "$3" "$4"
	else
		printf 'UNEXPECTED   %-24s %-14s %s; expected %s. The end of %s:\n' "$1" "$3" "$4" "$2" "$5"
		tail -n 40 "$5" 2>/dev/null || true
		wrong=1
	fi
}

check_model() {
	local log="$out/$1.out" got module
	module="$(sed -n 's/^\\\* module: //p' "$here/tla/$1.cfg")"
	tlc "${module:-Shown}" "$1" auto "$log"
	if grep -q 'No error has been found' "$log"; then
		got=pass
	elif grep -q 'Temporal properties were violated' "$log"; then
		got=EndsRight
	else
		got="$(sed -n 's/^Error: \(Invariant\|Action property\) \([A-Za-z]*\) is violated.*/\2/p' "$log" | head -n 1)"
	fi
	verdict "$1" "$(sed -n 's/^\\\* expect: //p' "$here/tla/$1.cfg")" "${got:-broken}" \
		"$(sed -n 's/.* \([0-9,]*\) distinct states found.*/\1 states/p' "$log" | tail -n 1)" "$log"
}

# check_runs NAME EXPECTED FILE: "pass" is every run, "refused" not one.
check_runs() {
	local log="$out/$1.out" told="$out/$1.txt" model got
	model="$(sed -n 's/^\\\* model: //p' "$3" | head -n 1)"
	case "$model" in
	web | phone) tlc ShownTrace "trace-$model" 1 "$log" "$3" ;;
	web-pins | web-mentions | phone-pins | phone-mentions) tlc ListsTrace "trace-$model" 1 "$log" "$3" ;;
	server) tlc ServerTrace trace-server 1 "$log" "$3" ;;
	*) say "$3 does not say which model it belongs to" && judged=1 && exit 2 ;;
	esac
	if grep -q 'No error has been found' "$log" && python3 -I "$here/trace/tell.py" runs "$3" "$log" >"$told"; then
		got="$(sed -n '1s/:.*//p' "$told")"
		verdict "$1" "$2" "$got" "$(sed -n '1s/^[a-z-]*: //p' "$told")" "$told"
	else
		verdict "$1" "$2" broken "" "$log"
	fi
}

# One run at a time: the results are shared.
mkdir -p "$out"
if command -v flock >/dev/null; then
	exec 9>"$out/lock"
	flock -n 9 || { say "waiting for another run in $out"; flock 9; }
fi

case "${1:-}" in
tla)
	shift
	fetch_tla
	if [ "$#" -eq 0 ]; then
		set -- $(cd "$here/tla" && grep -L '^\\\* long: ' -- *.cfg recorded/*.tla | sed 's/\.[a-z]*$//; s:/:-:; /^trace-/d')
	elif [ "$*" = long ]; then
		set -- $(cd "$here/tla" && grep -l '^\\\* long: ' -- *.cfg | sed 's/\.cfg$//')
	fi
	for name in "$@"; do
		case "$name" in
		recorded-*) file="$here/tla/recorded/${name#recorded-}.tla"
			check_runs "$name" "$(sed -n 's/^\\\* expect: //p' "$file")" "$file" ;;
		*) check_model "$name" ;;
		esac
	done
	;;
runs)
	shift
	[ "$#" -gt 0 ] || { say "which file?" && judged=1 && exit 2; }
	fetch_tla
	for file in "$@"; do check_runs "$(basename "$file" .tla)" pass "$(realpath "$file")"; done
	;;
story)
	python3 -I "$here/trace/tell.py" story "$out/${2:?a configuration that run.sh tla has run}.out"
	;;
*)
	sed -n '3,15s/^# \{0,1\}//p' "${BASH_SOURCE[0]}"
	judged=1
	exit 2
	;;
esac
judged=1
exit "$wrong"
