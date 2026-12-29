#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# What the run.sh of a model in Veil does: proof, questions, and recorded runs. Sourced, after `here` is set to the
# model's folder:
#
#   . "$here/../../../tools/formal/veil/model.sh"
#   model History "$@"
#
# The folder has, besides what `veil.sh new` puts there:
#
#   History.lean     the model. Its rules are the names in `assumption [rules]`, and what is below `/-! ## Why they
#                    hold -/` only helps the proof.
#   questions.txt    what `run.sh questions` asks. Each line has a name, the expected answer (`pass`, or the theorem that
#                    breaks, or several, with commas), how many there are of each `type` of the model (messages and
#                    requests), the rule that is switched off (`-`: none), the longest run to try, if not all (`-`), or
#                    `in-the-end` to ask for the `temporal` theorems instead, and the actions that happen, if not all:
#                    with fewer, a long way to a failure can still be found. A line `# reached: ...` is a theorem that
#                    only the question `reached` has. It must fail, which shows that the checks get to a state worth
#                    asking about.
#   Runs.lean        optional: whether the model allows a recorded run, with examples in recorded/

. "$(dirname "${BASH_SOURCE[0]}")/veil.sh"

listed() { grep -v '^#' "$here/questions.txt"; }

# The model with these questions in place of the proof: one file for all of them takes much less than one for each.
ask() {
	local name off depth only rule rules action actions type types sep fields check guards=()
	rules="$(sed -n 's/^assumption \[rules\] //p' "$here/$model_file.lean" | sed 's/∧/ /g')"
	[ -n "$rules" ] || { say "$model_file.lean has no assumption [rules]" && exit 3; }
	types=($(sed -n 's/^type //p' "$here/$model_file.lean"))
	# For questions that leave some actions out, `may_<action>` is one more rule. Only for them: it makes Lean slower.
	actions="$(sed -n 's/^action \([A-Za-z]*\) .*{$/\1/p' "$here/$model_file.lean")"
	if listed | grep -E "^($(IFS='|' && echo "$*"))( +[^ ]+){$((${#types[@]} + 4))}" >/dev/null; then
		guards=(-e 's/^action \([A-Za-z]*\) .*{$/&\n  require may_\1/'
			-e "/^#gen_state\$/{s/^/$(printf 'immutable individual may_%s : Bool\\n' $actions)\\n/}")
	else
		actions=""
	fi
	sed -e '/^-- the app as it is\./d; /^assumption \[rules\]/d' -e '/^\/-! ## Why they hold -\/$/,$d' \
		"${guards[@]}" "$here/$model_file.lean"
	[ "$1" != reached ] || sed -n 's/^# reached: /safety [reached] /p' "$here/questions.txt"
	printf '\n#gen_spec\n'
	for name in "$@"; do
		read -ra fields < <(listed | grep "^$name ")
		fields=("${fields[@]:2}")
		off="${fields[${#types[@]}]}" depth="${fields[${#types[@]} + 1]:--}" only="${fields[*]:${#types[@]} + 2}" check=model
		[ "$depth" != in-the-end ] || { check=temporal && depth=-; }
		[[ "$off" = - || " $rules " = *" $off "* ]] || { say "$name switches off $off, which is no rule" && exit 3; }
		printf '\n#%s_check compiled {' "$check"
		sep=' '
		for type in "${!types[@]}"; do
			printf '%s%s := Fin %s' "$sep" "${types[type]}" "${fields[type]}"
			sep=', '
		done
		printf ' } {'
		sep=' '
		for rule in $rules; do
			printf '%s%s := %s' "$sep" "$rule" "$([ "$rule" = "$off" ] && echo false || echo true)"
			sep=', '
		done
		for action in $only; do
			[[ " ${actions//$'\n'/ } " = *" $action "* ]] || { say "$name has $action, which is no action" && exit 3; }
		done
		for action in $actions; do
			printf ', may_%s := %s' "$action" "$([[ -z "$only" || " $only " = *" $action "* ]] && echo true || echo false)"
		done
		[ "$depth" = - ] || depth=" (maxDepth := $depth)"
		printf ' }%s\n' "${depth#-}"
	done
	printf '\nend %s\n' "$model_file"
}

questions() {
	local log name got detail together=() ends=() groups=() group
	[ "$#" -gt 0 ] || set -- $(listed | cut -d ' ' -f 1)
	for name in "$@"; do
		listed | grep -q "^$name " || { say "no such question: $name" && judged=1 && exit 2; }
		if [ "$name" = reached ]; then groups+=(reached)
		elif listed | grep -qE "^$name .* in-the-end( |$)"; then ends+=("$name")
		else together+=("$name"); fi
	done
	# Not in the same file as the others: Lean keeps the memory of a search until the end of the file.
	[ "${#ends[@]}" -eq 0 ] || groups=("${ends[*]}" "${groups[@]}")
	[ "${#together[@]}" -eq 0 ] || groups=("${together[*]}" "${groups[@]}")
	for group in "${groups[@]}"; do
		log="$work/questions.log"
		[ "$group" != reached ] || log="$work/reached.log"
		[ "$group" != "${ends[*]}" ] || log="$work/in-the-end.log"
		ask $group >"$work/project/Questions.lean"
		lean "$log" lake env lean Questions.lean || true
		while read -r name got detail; do
			verdict "$name" "$(listed | sed -n "s/^$name  *\([a-z_,]*\) .*/\1/p")" "$got" "$detail" \
				"$work/$name.out"
		done < <(paste -d ' ' <(tr ' ' '\n' <<<"$group") <(python3 -I "$veil_here/tell.py" "$log" "$work" $group))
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

built() { lean "$work/proof.log" lake build "$model_file" Recorded || { tail -n 20 "$work/proof.log" >&2 && exit 3; }; }

examples() {
	local file
	built
	for file in "$here"/recorded/*.txt; do
		check_runs "$(basename "$file" .txt)" "$(sed -n 's/^# expect: //p' "$file")" "$file"
	done
}

# model NAME ARGUMENTS...: does what the arguments say about NAME.lean, and ends the script. The head of the calling
# script explains them.
model() {
	local file without=()
	model_file="$1"
	shift
	case "${1:-all}" in
	all) prepare "$here"; proof "$model_file"; questions; [ ! -d "$here/recorded" ] || examples ;;
	proof) prepare "$here"; proof "$model_file" ;;
	kernel) prepare "$here"; kernel "$model_file" ;;
	questions) shift; prepare "$here"; questions "$@" ;;
	examples) prepare "$here"; examples ;;
	runs)
		shift
		while [ "${1:-}" = --without ]; do without+=("$1" "${2:?which rule?}") && shift 2; done
		[ "$#" -gt 0 ] || { say "which file?" && judged=1 && exit 2; }
		prepare "$here"
		built
		for file in "$@"; do check_runs "$(basename "$file" .txt)" pass "$(realpath "$file")" "${without[@]}"; done
		;;
	story) prepare "$here"; cat "$work/${2:?a question that run.sh questions has asked}.out" ;;
	*)
		sed -n '3,/^$/s/^# \{0,1\}//p' "$0"
		judged=1
		exit 2
		;;
	esac
	judged=1
	exit "$wrong"
}
