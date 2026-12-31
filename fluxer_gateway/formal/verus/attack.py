#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
"""Attacks the proof, to see that it says something: `run.sh verus attack` in the folder above (README.md).

    attack.py write SRC DIR    one file for Verus per attack, and plan.json with what should come of each
    attack.py judge DIR        compares that with Verus' answers, which run.sh has put beside them

- One mistake at a time in a copy of the gateway's code: it must be refused, and what is harmless accepted.
- `assert(false)` at the start of every function and in every loop: it must be refused everywhere. Where it isn't,
  something that is taken for granted contradicts itself, and there everything can be proved.
- `false` among the promises of each function of the gateway: it must be refused too, so its end can be reached.
- The opposite of what the example at the end says."""

import json
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile

# File, name, what stands there, and what to put there instead. A proof that accepts one of these doesn't say what we think.
MISTAKES = [
    (
        "eval.rs",
        "the roles go first",
        "grant_of(grants, set).as_stage().apply(after_everyone)",
        "everyone.apply(grant_of(grants, set).as_stage().apply(bits))",
    ),
    (
        "eval.rs",
        "the member's own rule is forgotten",
        "channel.rules().member_stage(user),",
        "Stage::IDENTITY,",
    ),
    (
        "eval.rs",
        "somebody kept out gets in",
        "Some(e) if e.is_quarantined() => Who::Quarantined,\n",
        "",
    ),
    (
        "eval.rs",
        "everybody but the owner is the owner",
        "if owner == Some(user)",
        "if owner != Some(user)",
    ),
    (
        "channels.rs",
        "everyone's rule is found by the wrong id",
        "if id == everyone_id",
        "if id != everyone_id",
    ),
    (
        "channels.rs",
        "a second rule for everyone replaces the first",
        "everyone = everyone.then(grant.as_stage());",
        "everyone = grant.as_stage();",
    ),
    (
        "channels.rs",
        "a second rule for a role replaces the first",
        "entry.1 = entry.1.merge(grant);",
        "entry.1 = grant;",
    ),
    (
        "channels.rs",
        "a role goes to the front of the list",
        "Err(i) => grants.insert(i, (idx, grant)),",
        "Err(_) => grants.insert(0, (idx, grant)),",
    ),
    (
        "channels.rs",
        "a member goes to the front of the list",
        "Err(i) => members.insert(i, (user, stage)),",
        "Err(_) => members.insert(0, (user, stage)),",
    ),
    (
        "channels.rs",
        "a member's older rule wins",
        "entry.1 = entry.1.then(stage);",
        "entry.1 = stage.then(entry.1);",
    ),
    (
        "channels.rs",
        "allow and deny are mixed up",
        "Grant::new(overwrite.allow, overwrite.deny)",
        "Grant::new(overwrite.deny, overwrite.allow)",
    ),
    (
        "stage.rs",
        "what a later rule denies stays allowed",
        "allow: (self.allow & !next.deny) | next.allow,",
        "allow: self.allow | next.allow,",
    ),
    (
        "rolesets.rs",
        "roles stay unsorted",
        "    roles.sort_unstable();\n",
        "",
    ),
    (
        "rolesets.rs",
        "a role counts twice",
        "    roles.dedup();\n",
        "",
    ),
    (
        "rolesets.rs",
        "what everyone may do is forgotten",
        "table.everyone_permissions(), |acc",
        "Permissions::empty(), |acc",
    ),
    (
        "rolesets.rs",
        "administrators are ordinary",
        "Base::All\n        } else {\n            Base::Bits(permissions)",
        "Base::Bits(permissions)\n        } else {\n            Base::Bits(permissions)",
    ),
    (
        "bits.rs",
        "a bit is looked for in the wrong word",
        "index.div_euclid(64)",
        "index.div_euclid(32)",
    ),
    (
        "bits.rs",
        "clearing a bit sets it",
        "*w &= !mask;",
        "*w |= mask;",
    ),
    (
        "bits.rs",
        "one set too many",
        "} else if len <= start {\n        0",
        "} else if len <= start {\n        1",
    ),
    (
        "signatures.rs",
        "deny wins among the roles",
        "x = (x & !d) | a;",
        "x = (x | a) & !d;",
    ),
    (
        "signatures.rs",
        "administrators are forgotten",
        "*slot = (x | admin) & tail;",
        "*slot = x & tail;",
    ),
    (
        "signatures.rs",
        "sets that don't exist get bits",
        "*slot = (x | admin) & tail;",
        "*slot = x | admin;",
    ),
    (
        "signatures.rs",
        "two rows are mixed up",
        "[&mut view, &mut view_members, &mut history]",
        "[&mut view_members, &mut view, &mut history]",
    ),
    (
        "signatures.rs",
        "everyone's deny wins over everyone's allow",
        "                if everyone.deny().contains(*bit) {\n"
        "                    x = 0;\n"
        "                }\n"
        "                if everyone.allow().contains(*bit) {\n"
        "                    x = u64::MAX;\n"
        "                }\n",
        "                if everyone.allow().contains(*bit) {\n"
        "                    x = u64::MAX;\n"
        "                }\n"
        "                if everyone.deny().contains(*bit) {\n"
        "                    x = 0;\n"
        "                }\n",
    ),
    (
        "signatures.rs",
        "a rule for one set works for all",
        "*a |= held;",
        "*a = u64::MAX;",
    ),
    (
        "signatures.rs",
        "the second set of a role replaces the first",
        "if plane.is_empty() {\n                        plane.resize(words, 0);\n                    }",
        "plane.clear();\n                    plane.resize(words, 0);",
    ),
    (
        "signatures.rs",
        "the wrong permission is asked for",
        "p.contains(Permissions::READ_MESSAGE_HISTORY)",
        "p.contains(Permissions::VIEW_CHANNEL)",
    ),
    (
        "roles.rs",
        "a role gets a new number every time",
        "        if let Some(idx) = self.resolve(id) {\n            return idx;\n        }\n",
        "",
    ),
    (
        "roles.rs",
        "the table forgets the new role",
        "self.index.insert_unique(hash, idx, |i| {",
        "self.index.insert_unique(hash, RoleIdx::EVERYONE, |i| {",
    ),
    (
        "roles.rs",
        "a role is stored under the wrong hash",
        "let hash = seeded.hash(&id);",
        "let hash = 0u64;",
    ),
    (
        "rolesets.rs",
        "a new set is empty",
        "roles: SmallVec::from_slice(roles),",
        "roles: SmallVec::new(),",
    ),
    (
        "apply.rs",
        "the roles aren't put in order",
        "let set = rolesets::normalize(idxs);",
        "let set = idxs;",
    ),
    (
        "apply.rs",
        "a list nobody can read lets somebody in",
        "quarantined: true,",
        "quarantined: false,",
    ),
    (
        "apply.rs",
        "a known role becomes everyone",
        "Some(idx) => idx,",
        "Some(_) => RoleIdx::EVERYONE,",
    ),
    (
        "roles.rs",
        "a deleted role keeps its rights",
        "*role = Role::ghost(role.id);",
        "role.present = false;",
    ),
    (
        "roles.rs",
        "a role that was there counts as told",
        "            role.present = false;\n        }\n        //@ proof { same_ids(was",
        "        }\n        //@ proof { same_ids(was",
    ),
    (
        "roles.rs",
        "new rights aren't written down",
        "                role.permissions = spec.permissions;\n",
        "",
    ),
    (
        "apply.rs",
        "a change isn't marked when the role loses its rights",
        "if before.permissions(idx) != role.permissions() {",
        "if !before.permissions(idx).contains(role.permissions()) {",
    ),
    (
        "apply.rs",
        "compared with the new table instead of the old",
        "            let before = plan.roles.clone();\n"
        "            Arc::make_mut(&mut plan.roles).replace(specs);\n",
        "            Arc::make_mut(&mut plan.roles).replace(specs);\n"
        "            let before = plan.roles.clone();\n",
    ),
    (
        "apply.rs",
        "a change of everyone's rights isn't marked",
        "                        plan.everyone_changed = true;\n",
        "",
    ),
    (
        "apply.rs",
        "everyone changed, and only some sets are refreshed",
        "    plan.rebase = if plan.everyone_changed {\n        Rebase::All",
        "    plan.rebase = if plan.everyone_changed {\n        Rebase::None",
    ),
    (
        "apply.rs",
        "only new sets are refreshed",
        "let mut sets = plan.rolesets.holding_any(&roles);",
        "let mut sets: Vec<RoleSetId> = Vec::new();",
    ),
    (
        "apply.rs",
        "the sets are found and not refreshed",
        "            Arc::make_mut(&mut plan.rolesets).rebase(&sets, &roles);\n",
        "",
    ),
    (
        "apply.rs",
        "refreshed only when no role has changed",
        "Rebase::Sets(sets) if !plan.changed_roles.is_empty()",
        "Rebase::Sets(sets) if plan.changed_roles.is_empty()",
    ),
    (
        "rolesets.rs",
        "only sets whose roles have all changed",
        "set.roles.iter().any(|r| roles.binary_search(r).is_ok())",
        "set.roles.iter().all(|r| roles.binary_search(r).is_ok())",
    ),
    (
        "rolesets.rs",
        "a set forgets everyone's rights",
        "roles.iter().fold(table.everyone_permissions(), |acc, idx| {",
        "roles.iter().fold(Permissions::empty(), |acc, idx| {",
    ),
]

# The same in the proof: a promise that is left out, and a line that takes something for granted.
PROOF_LINES = [
    (
        "channels.rs",
        "what compile promises is gone",
        "        //@     compiled(r, guild, overwrites@, final(roles).numbers()),\n",
        "",
        "refused",
    ),
    (
        "apply.rs",
        "what the loop over the roles has found is gone",
        "                //@     forall|x: RoleIdx| x < it.index@ && #[trigger] before.allows(x) != then.allows(x) ==> plan.changed_roles@.contains(x) && (x == 0 ==> plan.everyone_changed),\n",
        "",
        "refused",
    ),
    (
        "signatures.rs",
        "something is taken for granted",
        "                //@ proof { no_bits(); one_role_more",
        "                //@ proof { assume(false); no_bits(); one_role_more",
        "stopped",
    ),
]

# Changes that mean the same. The last one is refused all the same: a refusal says "look here", not always "this is wrong".
HARMLESS = [
    (
        "bits.rs",
        "> for >= in the tail",
        "if len >= start.saturating_add(64)",
        "if len > start.saturating_add(64)",
        "accepted",
    ),
    (
        "signatures.rs",
        "without the shortcut",
        "                if held == 0 {\n                    continue;\n                }\n",
        "",
        "accepted",
    ),
    (
        "stage.rs",
        "b | a instead of a | b",
        "allow: self.allow | other.allow,\n            deny: self.deny | other.deny,",
        "allow: other.allow | self.allow,\n            deny: other.deny | self.deny,",
        "refused",
    ),
]

# Places that Verus doesn't look at. proof.py must stop when a new one turns up (KNOWN and check_numbers there).
UNSEEN = [
    ("ids.rs", "everyone's role has another number", "RoleIdx = RoleIdx(0);", "RoleIdx = RoleIdx(1);"),
    (
        "apply.rs",
        "somebody else changes the table of roles",
        "Arc::make_mut(&mut plan.roles).replace(specs);",
        "Arc::make_mut(&mut plan.roles).replace(specs);\n            Arc::make_mut(&mut plan.roles).clear();",
    ),
    ("rolesets.rs", "a set's rights are changed elsewhere", "impl RoleSets {", "fn f(s: &mut RoleSet) { s.base = Base::All; }\nimpl RoleSets {"),
]

EXAMPLE = [
    ("member 5 may not see the channel", "assert(on(r, VIEW_CHANNEL_AT));", "assert(!on(r, VIEW_CHANNEL_AT));"),
    ("member 5 may read the history", "assert(!on(r, READ_MESSAGE_HISTORY_AT));", "assert(on(r, READ_MESSAGE_HISTORY_AT));"),
    (
        "member 5 is an administrator",
        "assert(!guild_wide(specs, guild, ids, ADMINISTRATOR_AT));",
        "assert(guild_wide(specs, guild, ids, ADMINISTRATOR_AT));",
    ),
]

FUNCTION = re.compile(r"^\s*(?:proof fn|fn|for |while )")


def joined(src, *options):
    """What proof.py makes of these files, or why it stops."""
    script = pathlib.Path(__file__).parent / "proof.py"
    run = subprocess.run([sys.executable, str(script), str(src), *options], capture_output=True, text=True)
    return (run.stdout, None) if run.returncode == 0 else (None, run.stderr.strip())


def replaced(text, old, new, name):
    if (n := text.count(old)) != 1:
        sys.exit(f"attack.py is out of date: {name!r} finds {n} places")
    return text.replace(old, new)


def false_everywhere(text):
    """`assert(false)` in every function, lemma and loop: the text, and for each the line and the name."""
    lines, out, marks, i = text.split("\n"), [], [], 0
    while i < len(lines):
        line = lines[i]
        if FUNCTION.match(line) and "external_body" not in "".join(lines[max(0, i - 2):i]):
            name, proof = line.strip()[:70], "proof fn" in line
            # The brace that opens the body: the first that ends a line or stands alone, after what is promised.
            body, j = None, i
            while j < len(lines):
                s = lines[j]
                if s.strip() == "{" or (j == i and s.rstrip().endswith("{")) or re.match(r"^\s*\) (-> .*)?\{$", s):
                    body = j
                    break
                if (j == i and s.rstrip().endswith(("}", ";"))) or s.startswith("{ "):
                    break
                j += 1
            if body is not None:
                out += lines[i:body + 1] + ["assert(false);" if line.strip().startswith("proof") else "proof { assert(false); }"]
                marks.append((len(out), name))
                i = body + 1
                continue
            if proof and j < len(lines) and lines[j].startswith("{ "):
                out += lines[i:j] + ["{ assert(false); " + lines[j][2:]]
                marks.append((len(out), name))
                i = j + 1
                continue
            if proof and j == i:
                before, after = line.split(" { assert", 1) if " { assert" in line else line.rsplit(" { ", 1)
                out.append(before + " { assert(false); " + ("assert" if " { assert" in line else "") + after)
                marks.append((len(out), name))
                i += 1
                continue
        out.append(line)
        i += 1
    return "\n".join(out), marks


def false_promises(text):
    """The text once for each function of the gateway, with `false` among what it promises."""
    for m in re.finditer(r"^\s*ensures\b", text, re.M):
        *_, (kind, name) = re.findall(r"^\s*(proof fn|spec fn|fn) (\w+)", text[:m.start()], re.M)
        head = text.rfind("fn " + name, 0, m.start())
        if kind == "fn" and "external_body" not in text[max(0, head - 60):m.start()]:
            yield name, text[:m.end()] + " false," + text[m.end():]


def write(src, folder):
    folder.mkdir(parents=True, exist_ok=True)
    for old in folder.iterdir():
        old.unlink()
    plan = []

    def add(name, expected, text, **more):
        file = f"{len(plan):03}"
        if text is not None:
            (folder / f"{file}.rs").write_text(text)
        plan.append({"file": file, "name": name, "expected": expected, **more})

    text, why = joined(src)
    if why:
        sys.exit(why)
    add("the code as it is", "accepted", text)
    everywhere, marks = false_everywhere(text)
    add("assert(false) everywhere", "refused", everywhere, marks=marks)
    for name, old, new in EXAMPLE:
        add(f"the example: {name}", "refused", replaced(text, old, new, name))
    for group, expected in ((MISTAKES, "refused"), (UNSEEN, "stopped"), (PROOF_LINES, None), (HARMLESS, None)):
        for file, name, old, new, *own in group:
            with tempfile.TemporaryDirectory() as copy:
                shutil.copytree(src, copy, dirs_exist_ok=True)
                path = pathlib.Path(copy) / file
                path.write_text(replaced(path.read_text(), old, new, name))
                # Verus is to refuse a mistake itself, also where proof.py would have stopped before.
                changed, why = joined(copy, *(["--unseen"] if group is MISTAKES else []))
            add(name, expected or own[0], changed, stopped=why)
    for name, changed in false_promises(text):
        add(f"{name} promises false", "refused", changed)
    (folder / "plan.json").write_text(json.dumps(plan))


def answer(folder, row):
    """What became of one attack, and why."""
    if row.get("stopped"):
        return "stopped", row["stopped"]
    log = (folder / f"{row['file']}.rs.txt").read_text()
    found = re.search(r"verification results:: (\d+) verified, (\d+) errors", log)
    if not found:
        return "no result", log[-400:]
    if found[2] == "0":
        return "accepted", f"{found[1]} verified"
    if "marks" in row:
        failed = {int(n) for n in re.findall(rf"assertion failed\n\s*--> \S*{row['file']}\.rs:(\d+):", log)}
        missed = [name for line, name in row["marks"] if line not in failed]
        if missed:
            return "accepted in places", "; ".join(missed)
        return "refused", f"in all {len(row['marks'])} places"
    return "refused", re.findall(r"^error: (.*)$", log, re.M)[0]


def judge(folder):
    plan, wrong = json.loads((folder / "plan.json").read_text()), 0
    for row in plan:
        got, why = answer(folder, row)
        good = got == row["expected"]
        wrong += not good
        print(f"{'as expected ' if good else 'UNEXPECTED  '} {row['name']}: {got} ({why})")
    print(f"{len(plan)} attacks, {wrong} unexpected")
    return 1 if wrong else 0


if __name__ == "__main__":
    if sys.argv[1:2] == ["write"] and len(sys.argv) == 4:
        write(pathlib.Path(sys.argv[2]), pathlib.Path(sys.argv[3]))
    elif sys.argv[1:2] == ["judge"] and len(sys.argv) == 3:
        sys.exit(judge(pathlib.Path(sys.argv[2])))
    else:
        sys.exit(__doc__)
