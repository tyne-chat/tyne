#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
"""Reads what Veil's model checker said to the questions of model.sh.

tell.py LOG FOLDER NAME...

The log answers the questions in the order of their names. For each this prints a line, `<answer> <detail>`, and writes
the story to FOLDER/<name>.out: the steps that led to the failure, each with what it changed.
"""

import re
import sys
from pathlib import Path

ANSWER = re.compile(r"^(?:\S+\.lean:\d+:\d+: error: )?(?=✅ No violation|❌ Violation)", re.M)
ERROR = re.compile(r"^\S+\.lean:\d+:\d+: error(?:\([\w.]+\))?: (?!❌ Violation).*", re.M)


def story(answer: str) -> tuple[str, str, str]:
    """The answer in a word, its size, and how it came to that."""
    if explored := re.match(r"✅ No violation \(explored (\d+) states\)", answer):
        return "pass", f"{int(explored[1]):,} states", ""
    broken = re.search(r"\(violates: ([\w, ]+)\)", answer.splitlines()[0])
    steps, before = [], {}
    for step in re.finditer(r"^  State (\d+) \(via (.*?)\):\n((?:    .*\n?)*)", answer, re.M):
        state = dict(line.strip().split(" = ", 1) for line in step[3].splitlines() if " = " in line)
        changed = "  ".join(f"{name}={value}" for name, value in state.items() if before and before.get(name) != value)
        steps.append(f"{step[1]:>3} {step[2]:<45} {changed}".rstrip())
        before = state
    name = broken[1].replace(" ", "") if broken else "broken"
    return name, f"after {len(steps) - 1} steps", "\n".join([f"{name} does not hold:", *steps])


def main() -> None:
    log, folder, names = Path(sys.argv[1]).read_text(), Path(sys.argv[2]), sys.argv[3:]
    answers = ANSWER.split(log)[1:]
    # An action that Veil does not understand is left out, and the questions are answered without it.
    errors = [error[0] for error in ERROR.finditer(log)]
    if len(answers) != len(names):
        errors.append(f"{len(answers)} answers to {len(names)} questions: {sys.argv[1]}")
    for index, name in enumerate(names):
        word, size, steps = ("broken", "", "\n".join(errors)) if errors else story(answers[index])
        (folder / f"{name}.out").write_text(steps + "\n")
        print(word, size)


main()
