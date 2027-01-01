#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# Checks the TLA+ model of how the media proxy's jobs wait (README.md). Needs Docker; TLC runs in a container with a
# memory and a time limit.
#
#   run.sh [configuration...]   about two minutes for all
#
# Ends with 0 when every result is the expected one, 1 when one is not, and 3 when a check could not run.
#
# FORMAL_WORK    where TLC and the results go (default: ~/.cache/tyne-gateway-formal, shared with the gateway's)
# FORMAL_LIMIT   seconds for one configuration (default: 900)

set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
work="${FORMAL_WORK:-$HOME/.cache/tyne-gateway-formal}"
limit="${FORMAL_LIMIT:-900}"
out="$work/media-proxy"
# TLC's version and Java's are the gateway's.
eval "$(grep -E '^(tla_version|tla_sha256|java_image)=[^ ]+$' "$here/../../fluxer_gateway/formal/run.sh")"
jar="$work/tla2tools-${tla_version:?}.jar"

running="" judged=""
ended() {
	local status=$?
	[ -z "$running" ] || docker kill "$running" >/dev/null 2>&1 || true
	[ "$status" -eq 0 ] || [ -n "$judged" ] || exit 3
}
trap ended EXIT

mkdir -p "$out"
# One run at a time: the results are shared.
if command -v flock >/dev/null; then
	exec 9>"$out/lock"
	flock 9
fi
if [ ! -f "$jar" ]; then
	curl -fsSL --retry 3 -o "$jar.part" \
		"https://github.com/tlaplus/tlaplus/releases/download/v$tla_version/tla2tools.jar"
	echo "${tla_sha256:?}  $jar.part" | sha256sum -c - >/dev/null
	mv "$jar.part" "$jar"
fi

[ "$#" -gt 0 ] || set -- $(cd "$here/tla" && ls -- *.cfg | sed 's/\.cfg$//')
wrong=0
for name in "$@"; do
	log="$out/$name.out" status=0
	running="tyne-formal-media-proxy-$$"
	timeout "$limit" docker run --rm --name "$running" --memory 6g --memory-swap 6g --cpus "${FORMAL_CPUS:-4}" \
		--user "$(id -u):$(id -g)" --network none -v "$here/tla:/models:ro" -v "$jar:/tla2tools.jar:ro" -w /tmp \
		"${java_image:?}" sh -c 'cp /models/* . && exec java -Xss64m -XX:+UseParallelGC -Xmx4g -cp /tla2tools.jar \
			tlc2.TLC -workers auto -metadir states -config "$1.cfg" Waiting.tla' sh "$name" >"$log" 2>&1 || status=$?
	docker kill "$running" >/dev/null 2>&1 || true
	running=""
	if grep -q 'No error has been found' "$log"; then
		got=pass
	elif grep -q 'Temporal properties were violated' "$log"; then
		got=EndsWell
	elif grep -q '^Error: Deadlock reached' "$log"; then
		got=Stuck
	else
		got="$(sed -n 's/^Error: Invariant \([A-Za-z]*\) is violated.*/\1/p' "$log" | head -n 1)"
	fi
	[ "$status" -ne 124 ] || got="stopped after $limit s"
	expected="$(sed -n 's/^\\\* expect: //p' "$here/tla/$name.cfg")"
	states="$(sed -n 's/.* \([0-9,]*\) distinct states found.*/\1 states/p' "$log" | tail -n 1)"
	if [ "${got:-broken}" = "$expected" ]; then
		printf 'as expected  %-16s %-14s %s\n' "$name" "$got" "$states"
	else
		printf 'UNEXPECTED   %-16s %-14s %s; expected %s. The end of %s:\n' "$name" "${got:-broken}" "$states" "$expected" "$log"
		tail -n 40 "$log"
		wrong=1
	fi
done
judged=1
exit "$wrong"
