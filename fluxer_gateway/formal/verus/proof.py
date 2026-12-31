#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
"""proof.py SRC > permissions.rs: joins frame.rs and the gateway's own functions to one file that Verus can check.

SRC is `rust/crates/perm_core/src`. Its functions carry their proof with them, in comments that begin with `//@`.
In frame.rs a line `//= FILE: START` stands for the piece of FILE that begins with START and ends with its closing
brace, `A >> B` for the first B after A, and `A ... B` for everything from A up to and with the next B.

It stops, with the reason, when upstream has changed something that a proof would not notice (`KNOWN`, below)."""

import pathlib
import re
import sys

# A proof line that takes something for granted would prove nothing.
CHEATS = re.compile(r"//@.*\b(assume|admit|external_body|assume_specification|axiom)\b")

ROLE_OR_SET = {"role": ("RoleIdx", "Role"), "set": ("RoleSetId", "RoleSet")}


def numbered(m):
    """`|(i, role)| RoleIdx::from_index(i).map(|idx| (idx, role))`, and what it gives."""
    index, thing = ROLE_OR_SET[m[1]]
    return (
        f"|e: (usize, &{thing})| -> (o: Option<({index}, &{thing})>) ensures e.0 <= u32::MAX ==> o == Some((e.0 as u32, e.1)) "
        f"{{ let (i, {m[1]}) = e; {index}::from_index(i).map(|{m[2]}: {index}| -> (p: ({index}, &{thing})) "
        f"ensures p == ({m[2]}, {m[1]}) {{ ({m[2]}, {m[1]}) }}) }}"
    )


# What the gateway writes, and what Verus reads instead. Each line is a claim that the two mean the same, so each has
# to be read; nothing checks them. They only name what Verus' library doesn't know, say what a small closure gives, and
# take ids and sets of flags as plain numbers.
WORDS = [
    # A SmallVec behaves like a Vec.
    (r"SmallVec<\[(.+?); \d\]>", r"Vec<\1>"),
    (r"SmallVec::from_slice\((\w+)\)", r"copy_of(\1)"),
    (r"SmallVec::", "Vec::"),
    # One owner instead of a shared one: `make_mut` copies a table that somebody else still has.
    (r"Arc::make_mut\(&mut (plan\.\w+)\)", r"\1"),
    (r"let roles = plan\.roles\.clone\(\);", "let roles = &plan.roles;"),
    (r"Arc<\[u32\]>", "Vec<u32>"),
    # Numbers and names.
    (r"\b(?:RoleIdx|RoleSetId)::EVERYONE\b", "0u32"),
    (r"\brolesets::", ""),
    # What a closure gives, said beside it.
    (r"\|(\w+)\| \1\.id == id\)", r"|\1: &Role| -> (o: bool) ensures o == (\1.id == id) { \1.id == id })"),
    (
        r"\|set\| set\.roles\.as_slice\(\) == roles\)",
        "|set: &RoleSet| -> (o: bool) ensures o == (set.roles@ == roles@) { let same = set.roles.as_slice() == roles; "
        "proof { assert(same ==> set.roles@ =~= roles@); } same })",
    ),
    (
        r"\|r\| seeded\.hash\(&r\.id\)\)",
        "|r: &Role| -> (o: u64) ensures o == hash_of(*seeded, r.id.content()) { seeded.hash(&r.id) })",
    ),
    (
        r"\|set\| seeded\.hash\(set\.roles\.as_slice\(\)\)\)",
        "|set: &RoleSet| -> (o: u64) ensures o == hash_of(*seeded, set.roles@.map_values(|x: RoleIdx| x as int)) "
        "{ seeded.hash(set.roles.as_slice()) })",
    ),
    (r"\bRole::permissions\)", "|r: &Role| -> (o: Permissions) ensures o == r.permissions { r.permissions() })"),
    # Library functions that frame.rs describes.
    (r"(\w+)\.iter\(\)\.peekable\(\)", r"peekable(\1.iter())"),
    (r"([\w.]+?)\s*\.binary_search_by_key\((&\w+), \|\((\w), _\)\| \*\3\)", r"search(&\1, \2)"),
    (
        r"\|i\| self\.members\.get\(i\)",
        "|i: usize| -> (o: Option<&(UserId, Stage)>) ensures o == (if i < self.members@.len() "
        "{ Some(&self.members@[i as int]) } else { None }) { self.members.get(i) }",
    ),
    (r"\|\(_, stage\)\| \*stage", "|e: &(UserId, Stage)| -> (o: Stage) ensures o == e.1 { let (_, stage) = e; *stage }"),
    (r"\b(?:Permissions|MemberFlags)::([A-Z_]+)\b", r"\1"),
    (r"\bbits::", "bits_"),
    (
        r"\|p\| p\.get\(word\)",
        "|p| -> (o: Option<_>) ensures o == (if word < p@.len() { Some(&p@[word as int]) } else { None }) { p.get(word) }",
    ),
    (r"\|w\| w & mask != 0", "|w: &u64| -> (o: bool) ensures o == (*w & mask != 0) { w & mask != 0 }"),
    (
        r"\|v\| v\.wrapping_sub\(1\)",
        "|v: u64| -> (o: u64) ensures o == (if v == 0 { u64::MAX } else { (v - 1) as u64 }) { v.wrapping_sub(1) }",
    ),
    # What the work costs has no part in any answer.
    (r"^([ ]*)(?:meter|plan)\.charge\((?:.*\);\n|\n(?:\1 .*\n)*\1\);\n|.*\n(?:\1 .*\n)*\1\)\);\n)", ""),
    # `if A && let B` is `if A { if let B`.
    (r"if ([^\n]+)\n\s*&& (let [^\n]+)\n\s*\{\n([^\n]+\n)\s*\}", r"if \1 { if \2 {\n\3 } }"),
    (r"\bin (it: )?&mut (self\.\w+)", r"in \1\2.iter_mut()"),
    (r"\|\(i, (role|set)\)\| (?:RoleIdx|RoleSetId)::from_index\(i\)\.map\(\|(idx|id)\| \(\2, \1\)\)", numbered),
    (
        r"\|\(_, set\)\| set\.roles\.iter\(\)\.(any|all)\(\|r\| roles\.binary_search\(r\)\.is_ok\(\)\)",
        "|e: &(RoleSetId, &RoleSet)| -> (o: bool) ensures touches(e.1.roles@, roles@.to_set()) ==> o { let (_, set) = e; "
        r"set.roles.iter().\1(|r: &RoleIdx| -> (o: bool) ensures o == roles@.contains(*r) { find_in(roles, r).is_ok() }) }",
    ),
    (r"\|\(id, _\)\| id\)", "|e: (RoleSetId, &RoleSet)| -> (o: RoleSetId) ensures o == e.0 { let (id, _) = e; id })"),
    # The order in which roles are shown has no part in any answer either.
    (r"let mut present: Vec<RoleIdx> = self\n(?:.*\n)*?.*Role::input_order\)\);\n", "let present = any_order();\n"),
    # A table as it was, and whether another one is like it.
    (r"let before = plan\.roles\.clone\(\);", "let before = as_it_is(&plan.roles);"),
    (r"\*plan\.roles != \*before", "!looks_alike(&plan.roles, &before)"),
    (r"match plan\.rebase\.clone\(\)", "match &plan.rebase"),
    (r"plan\.changed_roles\.iter\(\)\.copied\(\)\.collect\(\)", "listed(&plan.changed_roles)"),
    (
        r"\.filter_map\(RoleSetId::from_index\)",
        ".filter_map(|i: usize| -> (o: Option<RoleSetId>) { RoleSetId::from_index(i) })",
    ),
    (r"sets\.extend\(new_sets\)", "extend(&mut sets, new_sets)"),
    (r"RoleId::new\(guild\.get\(\)\)", "guild"),
    (r"Permissions::all\(\)", "u64::MAX"),
    (r"Permissions::empty\(\)", "0u64"),
    (r"\bpub(\(crate\))? ", ""),
    (r"\bconst fn\b", "fn"),
]

# Verus looks at the functions that frame.rs names. That covers every role table, set and list of rules only while
# nobody else makes or changes one, so a new place where that happens has to be looked at: file, pattern, places.
KNOWN = [
    ("apply.rs", r"make_mut\(&mut plan\.roles\)", 3),
    ("apply.rs", r"make_mut\(&mut plan\.rolesets\)", 3),
    ("apply.rs", r"plan\.(?:roles|rolesets) = ", 0),
    ("apply.rs", r"plan\.(?:changed_roles|everyone_changed)(?:\.(?!iter|is_empty)\w+\(| = )", 2),
    ("channels.rs", r"(?<!struct )(?<!impl )(?<!-> )(?<!&)\bRules \{", 1),
    ("rolesets.rs", r"(?<!struct )(?<!impl )(?<!-> )\bRoleSet \{", 2),
    ("rolesets.rs", r"\.base = ", 2),
    ("roles.rs", r"\.permissions = ", 1),
]

src = pathlib.Path(sys.argv[1])
texts = {}


def read(name):
    if name not in texts:
        texts[name] = (src / name).read_text()
    return texts[name]


def cut(name, start):
    """The piece of a file that a `//=` line of frame.rs asks for."""
    whole = read(name)
    if " >> " in start:
        after, start = start.split(" >> ")
        if whole.count(after) != 1:
            sys.exit(f"{name} has changed: {after!r}")
        whole = whole[whole.index(after):]
        whole = whole[:whole.index("\n}\n") + 3]
    end = None
    if " ... " in start:
        start, end = start.split(" ... ")
    if (n := whole.count(start)) != 1:
        sys.exit(f"{name} has changed: {start!r} is there {n} times")
    at = whole.index(start)
    pad = re.search(r"[ ]*$", whole[:at])[0]
    code = whole[at:]
    if end:
        return pad + code[:code.index(end) + len(end)] + "\n"
    first = code.index("\n")
    if code[:first].rstrip().endswith(";"):
        return code[:first + 1]
    close = code.index("\n" + pad + "}") + len(pad) + 2
    return code[:close] + (";" if code[close] == ";" else "") + "\n"


def piece(name, start):
    """The same as Verus reads it: with its proof, which our comments hold, in the places where Verus wants it."""
    code = cut(name, start)
    if bad := CHEATS.search(code):
        sys.exit(f"a proof line may not take anything for granted: {bad[0]}")
    # What a closure, a function or a loop promises stands before its brace in Verus, and after it in our comments.
    code = re.sub(r"(\|[^|\n]*\|) \{\n\s*//@ (-> \(r: \w+\) ensures .*),\n", r"\1 \2 {\n", code)
    code = re.sub(
        r" \{\n((?:[ ]*//@ (?:requires|ensures|invariant|decreases|    ).*\n)+)([ ]*)",
        lambda m: "\n" + m[1] + "{\n" + m[2],
        code,
    )
    code = re.sub(r"^([ ]*)for (.+?) in (.+)\n(?=\s*//@ invariant)", r"\1for \2 in it: \3\n", code, flags=re.M)
    code = re.sub(r"^([ ]*)//@ ", r"\1", code, flags=re.M)
    if re.search(r"\bfn ", start):
        code = re.sub(r"\) -> (.+?)( \{)?\n", r") -> (r: \1)\2\n", code, count=1)
    if name == "bits.rs":
        code = re.sub(r"\b(words_for|locate|test|set|assign|tail_mask)\(", r"bits_\1(", code)
    for pattern, new in WORDS:
        code = re.sub(pattern, new, code, flags=re.M)
    return code


def check_numbers():
    """Permissions, roles and ids are plain numbers here. That is right while the types know every bit and compare like
    their number."""
    flags, ids = read("flags.rs"), read("ids.rs")
    if "const _ = !0;" not in flags:
        sys.exit("flags.rs has changed: Permissions no longer knows every bit")
    for macro, number, names in (
        ("dense", "u32", ("RoleIdx", "RoleSetId")),
        ("snowflake", "u64", ("GuildId", "UserId", "RoleId")),
    ):
        shape = rf"macro_rules! {macro} .*?PartialOrd, Ord, Hash, Debug\)\]\s*pub struct \$name\({number}\);"
        if not re.search(shape, ids, re.S) or not all(f"{macro}!({name});" in ids for name in names):
            sys.exit(f"ids.rs has changed: {', '.join(names)} are no longer {number}s that compare like one")
    for name in ("RoleIdx", "RoleSetId"):
        if f"pub const EVERYONE: {name} = {name}(0);" not in ids:
            sys.exit(f"ids.rs has changed: {name}::EVERYONE is no longer 0")


def check_known():
    for name, pattern, known in KNOWN:
        code = re.sub(r"^\s*//.*\n", "", read(name), flags=re.M)
        if (n := len(re.findall(pattern, code))) != known:
            sys.exit(f"{name} has changed: {n} places instead of {known} match {pattern}")


def flag(name, kind):
    """A flag's value, and for a power of two the place of its bit."""
    values = re.findall(rf"const {name} = (?:(1 << (\d+))|(\d+));", read("flags.rs"))
    if len(values) != 1:
        sys.exit(f"flags.rs has changed: {name}")
    _, place, value = values[0]
    lines = [f"const {name}: {kind} = {1 << int(place) if place else value};"]
    return lines + ([f"const {name}_AT: u64 = {place};"] if place else [])


def main():
    check_numbers()
    if "--unseen" not in sys.argv:  # for attack.py, which wants Verus' own answer
        check_known()
    out = []
    for line in (pathlib.Path(__file__).parent / "frame.rs").read_text().splitlines():
        if m := re.fullmatch(r"//= flags\.rs: ([A-Z_]+) (\w+)", line):
            out += flag(m[1], m[2])
        elif m := re.fullmatch(r"(\s*)//= (\w+\.rs): (.+)", line):
            out.append(m[1] + piece(m[2], m[3].replace("\\n", "\n")).rstrip("\n"))
        else:
            out.append(line)
    print("\n".join(out))


if __name__ == "__main__":
    main()
