#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# Runs the gateway's formal checks and compares each result with the one written down for it
# (README.md). Needs Docker and git; every step runs in a container with a memory and a time limit.
#
#   run.sh routine [first seed]        what check.py and the nightly run, about seven minutes (README.md)
#   run.sh long                        the long Concuerror programs, about ten minutes
#   run.sh tla [configuration...]      the TLA+ models and their recorded moves, three minutes; without the long ones
#   run.sh tla long                    those, about twenty minutes
#   run.sh concuerror [program...]     programs over real modules, in every order on one node
#   run.sh eta [scenario [seeds]]      two whole simulated gateway nodes, seeded (default: 100 seeds)
#   run.sh eta scenario first-last     the seeds from first to last
#   run.sh eta scenario =seed          one schedule, step by step, with the gateway's own log
#   run.sh moves folder                what real nodes did, written down by trace/gw_watch.erl
#   run.sh verus                       the proof of who may do what in a channel, ten seconds
#   run.sh verus attack                mistakes planted in the code, which the proof has to refuse, about 15 minutes
#
# Ends with 0 when every result is the expected one, 1 when one is not, and 3 when a check could not
# run (a download, or something that no longer compiles).
#
# FORMAL_WORK    where tools, copies and results go (default: ~/.cache/tyne-gateway-formal)
# FORMAL_IMAGE   an image with the gateway's toolchain, instead of building the one its Dockerfile names
# FORMAL_LIMIT   seconds for one program or scenario (default: 900)

set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
gateway="$(dirname "$here")"
work="${FORMAL_WORK:-$HOME/.cache/tyne-gateway-formal}"
limit="${FORMAL_LIMIT:-900}"

tla_version=1.7.4
tla_sha256=936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88
java_image=eclipse-temurin:21-jre@sha256:29a28010cbba870b62ada5c495c258393aef8476c9ba886059de4901024bbd6b
concuerror_repo=https://github.com/QuinnWilton/Concuerror
concuerror_commit=2661787d95c6e1681f970a506aeff995618a9b9f
eta_repo=https://github.com/jessestimpson/eta
eta_commit=aea7b6bc8f322333caa16807215eda617352cf27
# Verus works with one release of Rust only, so it has an image of its own: upstream may take a newer one for the gateway.
verus_version=0.2026.12.27.fb52791
verus_sha256=5ba9497f2f90cf652b3aced4b5cb259cac6345b69f47c4c704c6a8702e78ac75
rust_image=rust:1.100.1-slim-trixie@sha256:391b75c3f92c9be38199a8c5b93a4e05394f1b33e288aac99f327706f918a578

say() { printf '%s\n' "$*" >&2; }

running="" judged=""
ended() {
	local status=$?
	[ -z "$running" ] || docker kill "$running" >/dev/null 2>&1 || true
	[ "$status" -eq 0 ] || [ -n "$judged" ] || exit 3
}
trap ended EXIT

# capped NAME SECONDS MEMORY DOCKER-ARGUMENTS...
capped() {
	local what="$1" seconds="$2" memory="$3" status=0
	shift 3
	running="tyne-formal-$what-$$"
	trap ended EXIT # again, for a call in a pipeline, which is a shell of its own
	timeout "$seconds" docker run --rm --name "$running" --memory "$memory" --memory-swap "$memory" \
		--cpus "${FORMAL_CPUS:-4}" --user "$(id -u):$(id -g)" "$@" || status=$?
	docker kill "$running" >/dev/null 2>&1 || true
	running=""
	[ "$status" -ne 124 ] || say "$what: stopped after $seconds s"
	return "$status"
}

# The gateway's own toolchain: its Dockerfile's build stage up to the first line that needs the sources.
toolchain() {
	local text tag
	if [ -z "${FORMAL_IMAGE:-}" ]; then
		text="$(awk '/^FROM .* AS build$/ { on = 1 } on && /^(WORKDIR|COPY [^-])/ { exit } on' "$gateway/Dockerfile")"
		text="$text"$'\nENV RUSTFLAGS='
		tag="tyne-gateway-formal:$(printf '%s' "$text" | sha256sum | cut -c 1-12)"
		if ! docker image inspect "$tag" >/dev/null 2>&1; then
			say "building $tag from the gateway's Dockerfile"
			printf '%s\n' "$text" | docker buildx build --load -t "$tag" - >&2
		fi
		FORMAL_IMAGE="$tag"
	fi
}

# A tool at one commit, with our patches: sets `tool` to its folder. Both tools live in personal repositories, so
# when one does not answer, the fork in tyne-chat has to have it.
fetch_tool() {
	local name="$1" repo="$2" commit="$3" patch="$4"
	tool="$work/$name-${commit:0:8}-$(sha256sum "$patch" | cut -c 1-8)"
	[ ! -d "$tool" ] || return 0
	say "fetching $repo at ${commit:0:8}"
	rm -rf "$tool.part"
	git init -q "$tool.part"
	if ! GIT_TERMINAL_PROMPT=0 git -C "$tool.part" fetch -q --depth 1 "$repo" "$commit"; then
		repo="https://github.com/tyne-chat/$(basename "$repo")"
		say "trying $repo"
		GIT_TERMINAL_PROMPT=0 git -C "$tool.part" fetch -q --depth 1 "$repo" "$commit"
	fi
	git -C "$tool.part" checkout -q FETCH_HEAD
	git -C "$tool.part" apply "$patch"
	mv "$tool.part" "$tool"
}

# The gateway as it is in the working tree, with one more test helper, compiled in a copy.
build_gateway() {
	local copy="$work/gateway" part
	mkdir -p "$copy/bouncer_proto"
	for part in src test bouncer_proto/src; do
		rm -rf "${copy:?}/$part"
		cp -R "$gateway/$part" "$copy/$part"
	done
	for part in gleam.toml manifest.toml bouncer_proto/gleam.toml bouncer_proto/manifest.toml; do
		cp "$gateway/$part" "$copy/$part"
	done
	cp "$1" "$copy/test/support/"
	# New times, or the compiler keeps what it built from another version of a file.
	find "$copy/src" "$copy/test" "$copy/bouncer_proto/src" -name '*.gleam' -exec touch {} +
	in_toolchain build 900 bridge 'gleam build >/work/gateway-build.log 2>&1 || { tail -40 /work/gateway-build.log; exit 1; }'
}

# in_toolchain NAME SECONDS NETWORK COMMAND [ARGUMENTS...]
in_toolchain() {
	local name="$1" seconds="$2" network="$3" command="$4"
	shift 4
	mkdir -p "$work/gateway" "$work/home"
	capped "$name" "$seconds" 6g --network "$network" -e HOME=/work/home -v "$work:/work" -v "$here:/formal:ro" \
		-w /work/gateway --entrypoint bash "$FORMAL_IMAGE" -c "$command" bash "$@"
}

# verdict NAME EXPECTED GOT DETAIL LOG
wrong=0 unable=""
verdict() {
	if [ "$2" = "$3" ]; then
		printf 'as expected  %-32s %-14s %s\n' "$1" "$3" "$4"
	else
		printf 'UNEXPECTED   %-32s %-14s expected %s; the end of %s:\n' "$1" "$3" "$2" "$5"
		tail -n 60 "$5" 2>/dev/null || true
		wrong=1
	fi
}

fetch_tla() {
	jar="$work/tla2tools-$tla_version.jar"
	mkdir -p "$work/tla"
	if [ ! -f "$jar" ]; then
		curl -fsSL --retry 3 -o "$jar.part" \
			"https://github.com/tlaplus/tlaplus/releases/download/v$tla_version/tla2tools.jar"
		echo "$tla_sha256  $jar.part" | sha256sum -c - >/dev/null
		mv "$jar.part" "$jar"
	fi
}

# check_moves NAME EXPECTED TRACES [TEXT]: does the model allow what the gateway did? TRACES is a module
# written by trace/gw_trace.erl, TEXT the same for people. "pass": every move; "refused": not one.
check_moves() {
	local log="$work/tla/$1.out" story="$work/tla/$1.txt" jar model reached got="" detail=""
	fetch_tla
	rm -f "$log" "$story"
	if [ -f "$3" ]; then
		case "$(grep -o -m 1 '[A-Za-z]*Trace\.tla' "$3")" in Account*) model=account ;; Session*) model=session ;; *) model=membership ;; esac
		capped moves "$limit" 4g --network none -v "$here/tla:/models:ro" -v "$3:/Traces.tla:ro" -v "$jar:/tla2tools.jar:ro" \
			-w /tmp "$java_image" sh -c 'cp /models/*.tla /models/trace-*.cfg /Traces.tla . &&
				java -XX:+UseParallelGC -Xmx3g -cp /tla2tools.jar tlc2.TLC -workers 1 -metadir states -config "trace-$1.cfg" \
					"$2Trace.tla"' sh "$model" "${model^}" >"$log" 2>&1 || true
	fi
	if grep -q 'No error has been found' "$log" 2>/dev/null; then
		# How far it got through each: number, first line not done, and that number for a whole trace.
		reached="$(sed -n 's/^<<"reached", \([0-9]*\), \([0-9]*\), \([0-9]*\)>>$/\1 \2 \3/p' "$log" | sort -n -k 1,1 -k 2,2 |
			awk '{ last[$1] = $0 } END { for (t in last) print last[t] }' | sort -n)"
		detail="$(awk '{ n++; ok += $2 == $3 } END { printf "%d of %d recorded moves", ok, n }' <<<"$reached")"
		got="$(awk '{ if ($2 == $3) ok = 1; else no = 1 } END { print no ? (ok ? "some-refused" : "refused") : "pass" }' <<<"$reached")"
		if [ "$got" != "$2" ] && [ -f "${4:-}" ]; then
			awk 'NR == FNR { if ($2 != $3) { stop[$1] = $2; end[$1] = $3 } next }
				/^trace / { t = $2 + 0; told = (t in stop) && shown++ < 3; if (told) print; next }
				told && /^ *[0-9]/ { if ($1 + 0 < stop[t]) print
					else if ($1 + 0 == stop[t]) { print; print "     ^ the model has no way past this line"; } next }
				told && /^$/ && stop[t] == end[t] - 1 { print "     ^ the model allows each line, but not that this was all" }
				told' <(printf '%s\n' "$reached") "$4" >"$story"
			log="$story"
		fi
	fi
	verdict "$1" "$2" "${got:-broken}" "$detail" "$log"
}

run_tla() {
	local out="$work/tla" jar name models=()
	fetch_tla
	if [ "$#" -eq 0 ]; then
		set -- $(cd "$here/tla" && grep -L '^\\\* long: ' -- *.cfg recorded/*.tla | sed 's/\.[a-z]*$//; s:/:-:; /^trace-/d')
	elif [ "$*" = long ]; then
		# Each with a container, and so a time limit, of its own.
		for name in $(cd "$here/tla" && grep -l '^\\\* long: ' -- *.cfg | sed 's/\.cfg$//'); do run_tla "$name"; done
		return 0
	fi
	for name in "$@"; do
		case "$name" in
		recorded-*) check_moves "$name" "$(sed -n 's/^\\\* expect: //p' "$here/tla/recorded/${name#recorded-}.tla")" \
			"$here/tla/recorded/${name#recorded-}.tla" ;;
		*) models+=("$name") && rm -f "$out/$name.out" ;;
		esac
	done
	[ "${#models[@]}" -gt 0 ] || return 0
	set -- "${models[@]}"
	capped tla "$limit" 4g --network none -v "$here/tla:/models:ro" -v "$work:/work" -w /tmp "$java_image" sh -c '
		cp /models/*.tla /models/*.cfg .
		for name in "$@"; do
			case "$name" in account-*) model=Account ;; session-*) model=Session ;; membership-*) model=Membership ;; *) model=Bouncer ;; esac
			java -XX:+UseParallelGC -Xmx3g -cp "/work/'"$(basename "$jar")"'" tlc2.TLC -workers auto -metadir "states/$name" \
				-config "$name.cfg" "$model.tla" >"/work/tla/$name.out" 2>&1 || true
		done' sh "$@"
	for name in "$@"; do
		local log="$out/$name.out" got
		if grep -q 'No error has been found' "$log"; then
			got=pass
		elif grep -q 'Temporal properties were violated' "$log"; then
			got=Settles
		elif grep -q '^Error: Deadlock reached' "$log"; then
			got=Stuck
		else
			got="$(sed -n 's/^Error: Invariant \([A-Za-z]*\) is violated.*/\1/p' "$log" | head -n 1)"
		fi
		verdict "$name" "$(sed -n 's/^\\\* expect: //p' "$here/tla/$name.cfg")" "${got:-broken}" \
			"$(sed -n 's/.* \([0-9,]*\) distinct states found.*/\1 states/p' "$log" | tail -n 1)" "$log"
	done
}

programs="$here/concuerror/programs.txt"
# The programs whose fourth column is $1: "long", or nothing for the ones that run routinely.
programs_marked() {
	awk -F '|' -v mark="$1" '/^#/ { next } { gsub(/ /, "", $1); gsub(/ /, "", $4) } $4 == mark { print $1 }' "$programs"
}

run_concuerror() {
	local out="$work/concuerror" tool list="$programs" name expected waits log got
	mkdir -p "$out/stubs"
	toolchain
	fetch_tool concuerror "$concuerror_repo" "$concuerror_commit" "$here/concuerror/concuerror.patch"
	if [ ! -x "$tool/bin/concuerror" ]; then
		in_toolchain tool 600 bridge 'cd "$1" && rebar3 escriptize >/work/concuerror/build.log 2>&1 || { tail -40 /work/concuerror/build.log; exit 1; }' "/work/$(basename "$tool")"
	fi
	build_gateway "$here/concuerror/gateway_orders.gleam"
	in_toolchain stubs 120 none 'rm -f /work/concuerror/stubs/*.beam
		erlc +debug_info -o /work/concuerror/stubs /formal/concuerror/*.erl /formal/concuerror/stubs/*.erl'
	[ "$#" -gt 0 ] || set -- $(sed -n '/^#/!s/ .*//p' "$list")
	for name in "$@"; do
		IFS='|' read -r _ expected waits _ < <(grep "^$name |" "$list") || { say "programs.txt has no $name"; judged=1; exit 2; }
		waits="${waits// /}"
		log="$out/$name.txt"
		rm -f "$log"
		in_toolchain "$name" "$limit" none '
			tool="$1" name="$2"; shift 2
			for lib in build/dev/erlang/*/ebin; do set -- --pa "$lib" "$@"; done
			"$tool/bin/concuerror" "$@" --pa /work/concuerror/stubs -m support@gateway_orders -t "$name" \
				--treat_as_normal killed --after_timeout 1000 -o "/work/concuerror/$name.txt"
			' "/work/$(basename "$tool")" "$name" ${waits:+--ignore_error} ${waits:+deadlock} >"$out/$name.console" 2>&1 || true
		got="$(sed -n 's/^Done at .*(Exit status: \([a-z]*\)).*/\1/p' "$log" 2>/dev/null | tail -n 1)"
		case "$got" in ok) got=pass ;; error) got=fail ;; *) got=broken log="$out/$name.console" ;; esac
		verdict "$name" "${expected// /}" "$got" \
			"$(sed -n 's/^  *Summary: //p' "$log" | tail -n 1)" "$log"
	done
}

run_scenario() {
	in_toolchain "$1" "$limit" none 'exec erl -noshell +S 2:2 +P 2000000 -pa build/dev/erlang/*/ebin \
		/work/eta/ebin /work/eta/rig /work/eta/rewritten -eval "gw_run:main(\"$1\", \"$2\")."' "$1" "$2" 2>&1
}

# run_eta SCENARIO SEEDS [SCENARIO SEEDS...]
run_eta() {
	local out="$work/eta" tool log
	mkdir -p "$out/ebin" "$out/rig" "$out/rewritten"
	toolchain
	fetch_tool eta "$eta_repo" "$eta_commit" "$here/eta/eta.patch"
	# The gateway's native library, from the working tree's Rust, as fluxer_gateway/scripts/nif.sh does.
	mkdir -p "$work/gateway/priv" "$work/cargo"
	capped nif 1800 6g --network bridge -e HOME=/work/home -e CARGO_HOME=/work/cargo -e CARGO_TARGET_DIR=/work/nif \
		-v "$work:/work" -v "$(dirname "$gateway"):/repository:ro" -w /repository/fluxer_gateway/rust \
		--entrypoint bash "$FORMAL_IMAGE" -c \
		'cargo build --locked --release -p gateway_nif >/work/eta/nif.log 2>&1 || { tail -40 /work/eta/nif.log; exit 1; }
		cp /work/nif/release/libgateway_nif.so /work/gateway/priv/gateway_nif.so'
	build_gateway "$here/eta/eta_rig.gleam"
	in_toolchain rewrite 900 none '
		set -e
		if [ "$(cat /work/eta/ebin/built 2>/dev/null)" != "$1" ]; then
			rm -f /work/eta/ebin/*
			erlc +debug_info -I "$1/include" -I "$1/src" -o /work/eta/ebin "$1"/src/*.erl
			sed "s/, *logger//; s/logger, *//" "$1/src/eta.app.src" >/work/eta/ebin/eta.app
			echo "$1" >/work/eta/ebin/built
		fi
		rm -f /work/eta/rig/* /work/eta/rewritten/*
		erlc +debug_info -pa /work/eta/ebin -o /work/eta/rig /formal/eta/*.erl /formal/trace/*.erl
		erl -noshell -pa /work/eta/ebin /work/eta/rig build/dev/erlang/*/ebin \
			-eval "{ok, _} = application:ensure_all_started(compiler), gw_build:main()."
		' "/work/$(basename "$tool")" >"$out/build.log" 2>&1 || { tail -n 40 "$out/build.log"; exit 1; }
	while [ "$#" -gt 0 ]; do
		log="$out/$1.txt"
		rm -rf "$work/traces/${1:?}"
		if ! run_scenario "$1" "$2" | tee "$log"; then
			wrong=1
			printf 'UNEXPECTED   %s; see %s\n' "$1" "$log"
		fi
		check_moves "$1-moves" pass "$work/traces/$1/Traces.tla" "$work/traces/$1/traces.txt"
		check_moves "$1-accounts" pass "$work/traces/$1/accounts/Traces.tla" "$work/traces/$1/accounts/traces.txt"
		check_moves "$1-sessions" pass "$work/traces/$1/sessions/Traces.tla" "$work/traces/$1/sessions/traces.txt"
		shift 2
	done
}

# run_moves FOLDER: what gw_watch.erl wrote on real nodes, one after the other on one host.
run_moves() {
	local folder one found=""
	folder="$(cd "$1" && pwd -P)"
	toolchain
	capped read 300 2g --network none -v "$here/trace:/trace:ro" -v "$folder:/moves" -w /tmp --entrypoint sh "$FORMAL_IMAGE" \
		-c 'erlc /trace/*.erl && erl -noshell -eval "gw_watch:moves([\"/moves\"]), halt()."'
	for one in "$folder"/moves/*/; do
		[ -f "$one/Traces.tla" ] || continue
		found=1
		check_moves "real-$(basename "$one")" pass "$one/Traces.tla" "$one/traces.txt"
	done
	[ -n "$found" ] || { say "no move in $folder"; return 1; }
}

# in_verus SECONDS COMMAND [ARGUMENTS...], in the folder with the proof
in_verus() {
	local seconds="$1" command="$2"
	shift 2
	capped verus "$seconds" 8g --network none -e HOME=/tmp -v "$tool:/verus:ro" -v "$work/verus:/proof" -w /proof \
		"$rust_image" sh -c "$command" sh "$@"
}

# Joined with &&, as `set -e` does nothing in a function whose failure somebody looks at.
fetch_verus() {
	local zip="$tool.zip"
	if [ ! -d "$tool" ]; then
		say "fetching Verus $verus_version"
		rm -rf "$tool.part"
		curl -fsSL --retry 3 -o "$zip" \
			"https://github.com/verus-lang/verus/releases/download/release/$verus_version/verus-$verus_version-x86-linux.zip" &&
			echo "$verus_sha256  $zip" | sha256sum -c - >/dev/null &&
			python3 -m zipfile -e "$zip" "$tool.part" &&
			chmod +x "$tool.part"/verus-x86-linux/{verus,rust_verify,z3} &&
			mv "$tool.part/verus-x86-linux" "$tool" &&
			rm -rf "$tool.part" "$zip" || return 1
	fi
	docker image inspect "$rust_image" >/dev/null 2>&1 || docker pull -q "$rust_image" >&2
}

# run_verus [attack]: is the gateway's own code for who may do what in a channel right for guilds of any size?
run_verus() {
	local out="$work/verus" crate="$gateway/rust/crates/perm_core/src" log got=""
	tool="$work/verus-$verus_version"
	mkdir -p "$out"
	if ! fetch_verus; then
		say "verus: could not run, as Verus or its image could not be fetched"
		unable=1
		return 0
	fi
	if [ "${1:-}" = attack ]; then
		python3 "$here/verus/attack.py" write "$crate" "$out/attack"
		# Verus takes one core for a file, 8 seconds for a yes and 22 for a no.
		in_verus 3600 'cd attack && ls *.rs | xargs -P 4 -I "{}" sh -c \
			"/verus/verus {} --multiple-errors 20 --num-threads 1 >{}.txt 2>&1 || true"'
		python3 "$here/verus/attack.py" judge "$out/attack" || wrong=1
		return 0
	fi
	log="$out/permissions.txt"
	rm -f "$log"
	# When proof.py stops, upstream has changed the code, and the log says where.
	if python3 "$here/verus/proof.py" "$crate" >"$out/permissions.rs" 2>"$log"; then
		in_verus "$limit" '/verus/verus permissions.rs' >"$log" 2>&1 || true
		got=broken
		grep -q '^verification results:: .* errors' "$log" && got=refused
		grep -q '^verification results:: [1-9][0-9]* verified, 0 errors' "$log" && got=pass
	else
		got=changed
	fi
	verdict verus pass "$got" "$(sed -n 's/^verification results:: //p' "$log")" "$log"
}

# One run at a time: the copy, the tools and the results are shared.
mkdir -p "$work"
if command -v flock >/dev/null; then
	exec 9>"$work/lock"
	flock -n 9 || { say "waiting for another run in $work"; flock 9; }
fi

case "${1:-}" in
routine)
	first="${2:-1}"
	# First, as it takes ten seconds and the others stop the script when something no longer compiles.
	run_verus
	run_concuerror $(programs_marked "")
	run_eta slow_load "$first-$((first + 29))" account_event "$first-$((first + 99))" drain "$first-$((first + 249))" \
		crossing "$first-$((first + 59))" community_join "$first-$((first + 29))" apps "$first-$((first + 59))" \
		resume "$first-$((first + 99))"
	;;
long)
	run_concuerror $(programs_marked long)
	;;
tla)
	shift
	run_tla "$@"
	;;
concuerror)
	shift
	run_concuerror "$@"
	;;
eta)
	shift
	if [ "$#" -eq 0 ]; then
		for name in $(sed -n 's/^scenario("\(.*\)") ->$/\1/p' "$here/eta/gw_run.erl"); do set -- "$@" "$name" 100; done
	fi
	run_eta "$1" "${2:-100}" "${@:3}"
	;;
moves)
	run_moves "${2:?the folder that gw_watch.erl wrote to}"
	;;
verus)
	run_verus "${2:-}"
	;;
*)
	sed -n '3,26s/^# \{0,1\}//p' "${BASH_SOURCE[0]}"
	judged=1
	exit 2
	;;
esac
judged=1
[ "$wrong" -ne 0 ] || [ -z "$unable" ] || exit 3
exit "$wrong"
