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

ANSWER = re.compile(r"^(?:\S+\.lean:\d+:\d+: error: )?(?=✅ No (?:liveness )?violation|❌ Violation)", re.M)
ERROR = re.compile(r"^\S+\.lean:\d+:\d+: error(?:\([\w.]+\))?: (?!❌ Violation).*", re.M)


STEP = re.compile(r" +State (\d+)(?: \(via (.*)\))?:")


def story(answer: str) -> tuple[str, str, str]:
    """The answer in a word, its size, and how it came to that. A run that never ends has steps that repeat."""
    if explored := re.match(r"✅ No (?:liveness )?violation \(.*?explored (\d+) (?:product )?states\)", answer):
        return "pass", f"{int(explored[1]):,} states", ""
    head, *lines = answer.splitlines()
    broken = re.search(r"\(violates: ([\w, ]+)\)", head)
    steps, states, loop = [], [], None
    for line in lines:
        if step := STEP.fullmatch(line):
            steps.append((step[1], step[2] or ""))
            states.append({})
        elif line.strip() == "Loop (repeats):":
            loop = len(steps)
        elif " = " in line and states:
            name, value = line.strip().split(" = ", 1)
            states[-1][name] = value
    told = []
    for index, (number, action) in enumerate(steps):
        if index == loop:
            told.append("and from here on, again and again:")
        before = states[index - 1] if index else {}
        changed = "  ".join(f"{name}={value}" for name, value in states[index].items() if before and before.get(name) != value)
        told.append(f"{number:>3} {action:<45} {changed}".rstrip())
    name = broken[1].replace(" ", "") if broken else "broken"
    size = f"after {len(steps) - 1} steps" if loop is None else f"after {loop - 1} steps, {len(steps) - loop} that repeat"
    return name, size, "\n".join([f"{name} does not hold:", *told])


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
