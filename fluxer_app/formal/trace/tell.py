#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
"""Retells what TLC says about the model of a message on the screen (../README.md); run.sh calls it.

tell.py story <TLC's output>           the steps that lead to a failure, with what each of them changed
tell.py runs <recorded runs> <output>  how many of the runs the model allows, and the shortest refused ones up to
                                       the line that it has no way past
"""

import re
import sys

SHOWN = 3


def copies(text):
    """Every copy of the message in short words: v3(text 2) is the message after three changes, of which the second
    was the last to touch its text."""

    def short(match):
        if match[1] == "0":
            return "-"
        return f"v{match[1]}(text {match[2]})" if match[3] == "TRUE" else f"v{match[1]} DELETED"

    return re.sub(r"\[v \|-> (\d+), text \|-> (\d+), there \|-> (TRUE|FALSE)\]", short, text)


def fields(text, names):
    """A record's fields, of which TLC changes the order as it likes."""
    return dict(re.findall(rf"(\w+) \|-> (.*?)(?=, (?:{names}) \|->|$)", text))


def requests(value):
    """`2:edit/answered v2(text 2) news <<v3(text 3)>>`: the second request, with the copy in its answer and the live
    events that came meanwhile."""
    names = "kind|stage|copy|news|was|edits|again|had|away"
    told = []
    for number, record in enumerate(re.findall(rf"\[ ?((?:{names}) \|-> .*?) ?\](?=, \[| ?>>$|, \d+ \|->|\)|$)", value), 1):
        found = fields(record, names)
        stage = found["stage"].strip('"')
        if stage == "free":
            continue
        text = f"{number}:{found['kind'].strip(chr(34))}/{stage}"
        if stage != "done":
            text += "" if found["copy"] == "-" else f" {found['copy']}"
            text += "" if found["news"].replace(" ", "") == "<<>>" else f" news {found['news']}"
        told.append(text)
    return " ".join(told)


def changes(value):
    """The changes that wait to be announced; "read again" once the server has read the message for that."""
    names = "copy|made|read|by"
    waiting = [fields(record, names) for record in re.findall(rf"\[ ?((?:{names}) \|-> [^\]]*?) ?\]", value)]
    return "{" + ", ".join(w["copy"] + (" read again" if w["read"] == "TRUE" else "") for w in waiting) + "}"


def story(output):
    before = {}
    for number, step, state in re.findall(
        r"State (\d+): (?:<(\w+)[^\n]*|<Initial[^\n]*|Stuttering)\n((?:/\\ .*\n| +.*\n)*)", copies(open(output, encoding="utf-8").read())
    ):
        now = {name: " ".join(value.split()) for name, value in re.findall(r"/\\ (\w+) = ((?:.|\n)*?)(?=\n/\\ |\n*$)", state)}
        if "request" in now:
            now["request"] = requests(now["request"])
        if "due" in now:
            now["due"] = changes(now["due"])
        order = ("row", "due", "live", "request", "screen", "store", "list", "latest", "opened", "online", "gone")
        changed = [f"{name}: {now[name]}" for name in order if name in now and now[name] != before.get(name)]
        if step and step != "Initial":
            print(f"{number:>3} {step:<17}{' | '.join(changed)}")
        before = now


def step_of(line):
    """A recorded line in short words."""

    def seen(match):
        has = f"   has {match[4]}" if match[4] else ""
        if match[2]:  # a list
            what = f"shows {match[3]}" if match[2] == "TRUE" else "not loaded" + ("" if match[3] == "-" else f", shows {match[3]}")
            return f"   {'open' if match[1] == 'TRUE' else 'closed'}, {what}{has}"
        return (f"   shows {match[3]}" if match[1] == "TRUE" else "   not open") + has

    line = copies(line.strip()[1:-1])
    line = re.sub(r", open \|-> (\w+)(?:, loaded \|-> (\w+))?, seen \|-> (.*?)(?:, stored \|-> (.*))?$", seen, line)
    return re.sub(r'(\w+) \|-> (?:"([^"]*)"|(\w+)),?', lambda m: m[2] if m[1] == "o" else f"{m[1]}={m[2] or m[3]}", line)


def runs(recorded, output):
    text = open(output, encoding="utf-8").read()
    ends = {}
    for run, line, end in re.findall(r'<<"reached", (\d+), (\d+), (\d+)>>', text):
        ends[int(run)] = (int(line), int(end))
    refused = {run: line for run, (line, end) in ends.items() if line < end}
    wrong = {int(run) for run, _ in re.findall(r'<<"wrong", (\d+), (\d+)>>', text)}
    got = "pass" if not refused else "refused" if len(refused) == len(ends) else "some-refused"
    rest = f"; {len(wrong)} came to rest with something wrong on the screen" if wrong else ""
    print(f"{got}: {len(ends) - len(refused)} of {len(ends)} recorded runs allowed{rest}")
    lines = [run.split(",\n  ") for run in re.findall(r"<<\n(  \[o.*?)>>", open(recorded, encoding="utf-8").read(), re.S)]
    for run, at in sorted(refused.items(), key=lambda item: item[1])[:SHOWN]:
        print(f"\nrun {run}, refused at line {at}:")
        for number, line in enumerate(lines[run - 1][:at], 1):
            print(f"{number:>5} {step_of(line)}")
        print("      ^ the model has no way past this line")


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "story":
        story(sys.argv[2])
    elif len(sys.argv) == 4 and sys.argv[1] == "runs":
        runs(sys.argv[2], sys.argv[3])
    else:
        sys.exit(__doc__)
