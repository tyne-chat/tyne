-- SPDX-License-Identifier: AGPL-3.0-or-later
import PersonaMatcher

/-!
# The table of cases

Lean proves things about the model, not about the TypeScript and the Dart. So this program asks the model
for its answer in many cases, and the tests of both apps must give the same ones.

    cases                  the committed table: `src/domains/persona/tests/PersonaMatcher.cases.jsonl`
    cases <seed> <count>   that many random cases, for a longer comparison (`run.sh random`)

One JSON object per line. The first has the emoji with their names, a line with `personas` starts a group,
and every other line is a case for the group above it.
-/

open PersonaMatcher

/-! ## Texts -/

/-- What JavaScript's `trim` takes off. Dart's also takes U+0085. -/
def isSpace (c : Char) : Bool :=
  let n := c.toNat
  (9 ≤ n && n ≤ 13) || n == 0x20 || n == 0xA0 || n == 0x1680 || (0x2000 ≤ n && n ≤ 0x200A) ||
    n == 0x2028 || n == 0x2029 || n == 0x202F || n == 0x205F || n == 0x3000 || n == 0xFEFF

/--
A few emoji from the table that both apps have. The names are without their colons. Every emoji that the
random texts can put together from `signs` has to be here, since the apps know them all.
-/
def emojis : List (String × List String) :=
  [("🐉", ["dragon"]), ("🦊", ["fox", "fox_face"]), ("👍", ["thumbsup", "+1"]),
    ("👍🏽", ["thumbsup::skin-tone-3", "+1::skin-tone-3"]), ("🏽", ["skin-tone-3"]), ("❤️", ["heart"]),
    ("🧔🏻‍♂️", ["man_beard::skin-tone-1"]), ("🖐🏻", ["hand_splayed::skin-tone-1"]), ("🧔", ["bearded_person"]),
    ("🧔🏽", ["bearded_person::skin-tone-3"]), ("🧔‍♂️", ["man_beard"]), ("🧔🏽‍♂️", ["man_beard::skin-tone-3"]), ("♂️", ["male_sign"]),
    ("🇫", ["regional_indicator_f"]), ("🇷", ["regional_indicator_r"]), ("🇸", ["regional_indicator_s"]), ("🇫🇷", ["flag_fr"]),
    ("🇷🇸", ["flag_rs"]), ("🇸🇷", ["flag_sr"]), ("🇸🇸", ["flag_ss"]), ("1️⃣", ["one"])]

/-- An emoji without its variation selectors, which only ask for the coloured picture. -/
def bare (emoji : String) : String := String.ofList (emoji.toList.filter (· != '\uFE0F'))

/-- Every name with its colons, and the emoji it means. -/
def written : List (String × String) :=
  emojis.flatMap fun (emoji, names) => names.map fun name => (s!":{name}:", bare emoji)

/-- What stands at the start of a text and is one emoji: a name, or the longest sign that is one. -/
def emojiAt (rest : List Char) : Option String :=
  let name := (written.map (·.1)).filter fun w => w.toList.isPrefixOf rest
  -- A variation selector does not count, inside an emoji or behind it.
  let sign := (List.range 17).map (fun n => String.ofList (rest.take n)) |>.filter fun w =>
    !w.startsWith "\uFE0F" && emojis.any fun (emoji, _) => bare emoji == bare w
  (name ++ sign).foldl (fun best w => if w.length > (best.getD "").length then some w else best) none

/-- A text as characters, each as it is written. An emoji is one. -/
partial def characters : List Char → List String
  | [] => []
  | c :: rest =>
    let here := (emojiAt (c :: rest)).getD c.toString
    here :: characters ((c :: rest).drop here.length)

def text (s : String) : List String := characters s.toList

def alphabet : Alphabet String where
  plain c := (written.lookup c).getD (if c.length > 1 then bare c else c)
  isName c := c.length > 1 && c.startsWith ":"
  isSpace c := match c.toList with | [c] => isSpace c | _ => false
  space := " "
  backslash := "\\"

/-! ## JSON -/

def quote (s : String) : String :=
  "\"" ++ String.join (s.toList.map fun c => match c with
    | '"' => "\\\"" | '\\' => "\\\\" | '\n' => "\\n" | '\t' => "\\t"
    | c => if c.toNat < 0x20 || (isSpace c && c != ' ') then
        let digits := String.ofList (Nat.toDigits 16 c.toNat)
        "\\u" ++ String.join (List.replicate (4 - digits.length) "0") ++ digits
      else c.toString) ++ "\""

def list (items : List String) : String := "[" ++ ", ".intercalate items ++ "]"

/-- A persona as it is written here: id, tags as prefix and suffix, tags on or off. -/
structure Someone where
  id : Nat
  tags : List (String × String)
  tagsOff : Bool := false
deriving Inhabited

def Someone.persona (p : Someone) : Persona String :=
  ⟨p.id, p.tags.map fun t => ⟨text t.1, text t.2⟩, p.tagsOff⟩

def Someone.json (p : Someone) : String :=
  let tags := list (p.tags.map fun t => list [quote t.1, quote t.2])
  s!"\{\"id\": \"{p.id}\", \"tags\": {tags}, \"tagsOff\": {p.tagsOff}}"

def groupLine (people : List Someone) : String :=
  s!"\{\"personas\": {list (people.map Someone.json)}}"

def caseLine (people : List Someone) (typed : String) (selected : Option Nat) (bareOk : Bool) : String :=
  let answer := match matchPersona alphabet (text typed) (people.map Someone.persona) selected bareOk with
    | .tagged id said => s!"\"by\": \"tag\", \"id\": \"{id}\", \"said\": {quote (String.join said)}"
    | .selected id said => s!"\"by\": \"selection\", \"id\": \"{id}\", \"said\": {quote (String.join said)}"
    | .account said => s!"\"by\": \"account\", \"said\": {quote (String.join said)}"
    | .escaped said true => s!"\"by\": \"escape\", \"endsSelection\": true, \"said\": {quote (String.join said)}"
    | .escaped said false => s!"\"by\": \"escape\", \"said\": {quote (String.join said)}"
  let chosen := match selected with | some id => s!"\"{id}\"" | none => "null"
  s!"\{\"text\": {quote typed}, \"selected\": {chosen}, \"bareOk\": {bareOk}, {answer}}"

/-! ## The committed table: every group with all of its texts -/

def around (texts : List String) : List String :=
  texts.flatMap fun t => [t, " " ++ t, t ++ " "]

def groups : List (List Someone × List String) := [
  -- Brackets inside brackets, a prefix, a suffix, and a persona whose tags are off.
  ([⟨1, [("[", "]")], false⟩, ⟨2, [("[[", "]]"), ("B:", "")], false⟩, ⟨3, [("", "-C")], false⟩,
    ⟨4, [("{", "}")], true⟩],
    around ["hi", "[hi]", "[[hi]]", "[[hi]", "[]", "[[]]", "[ ]", "[", "B:", "B: hi", "B:hi-C", "hi -C", "-C", "{hi}",
      "\\", "\\\\", "\\ hi", "\\[hi]", "\\ [hi]", "\\  hi", "\\\\ hi", "\\\\ B: hi", "\\\\B: hi", "\\ \\ hi"]
      ++ ["", " ", "[ hi ]", "hi \\", "\u00A0\\ hi", "\n [hi]\t"]),
  -- One sign on both sides, and the same sign twice (tyne-chat/tyne#1388).
  ([⟨1, [("-", "-")], false⟩, ⟨2, [("--", "")], false⟩],
    around ["-", "--", "---", "----", "-a", "a-", "-a-", "--a", "--a-", "- -"]),
  -- One emoji written in two ways, and two names of one emoji (tyne-chat/tyne#1386).
  ([⟨20, [(":dragon:", "")], false⟩, ⟨100, [("🐉", "")], false⟩, ⟨30, [(":thumbsup:", "")], false⟩,
    ⟨4, [(":+1:", "")], false⟩, ⟨5, [("", ":fox_face:")], false⟩],
    around ["🐉 hi", ":dragon: hi", "👍 hi", ":thumbsup: hi", ":+1: hi", "hi 🦊", "hi :fox_face:", "hi :fox:", "🐉", ":dragon:",
      "🐉🐉", ":dragon:🐉", "🐉:fox: :dragon:", ":unknown:dragon: hi", "🐉🦊"]),
  -- An emoji is one character: neither its name nor its parts match a tag that is only a piece of it.
  ([⟨1, [("👍", "")], false⟩, ⟨2, [("👍🏽", "")], false⟩, ⟨3, [("", ":thumbsup::skin-tone-3:")], false⟩,
    ⟨4, [(":", "")], false⟩, ⟨5, [("❤️", "")], false⟩, ⟨6, [(":man_beard::skin-tone-1:", "")], false⟩, ⟨7, [("🖐🏻", "")], false⟩],
    around ["👍 hi", "👍🏽 hi", ":thumbsup: hi", ":thumbsup::skin-tone-3: hi", ":+1::skin-tone-3: hi", "hi 👍🏽", "👍🏽",
      ": hi", ":dragon: hi", ":hi: hi", "❤️ hi", "❤ hi", ":heart: hi", "🧔🏻‍♂️ hi", ":man_beard::skin-tone-1: hi", "🖐🏻 hi",
      ":hand_splayed::skin-tone-1: hi", ":dragon::skin-tone-3: hi", "🧔🏻‍♂ hi", "🧔 hi", "🖐️🏻 hi", "🧔\u200D hi"]),
  -- Two halves of a flag are one flag only where they are one from the left. A digit in a keycap is no digit.
  ([⟨1, [("🇫🇷", "")], false⟩, ⟨2, [("", "🇷🇸")], false⟩, ⟨3, [("🇫", "")], false⟩, ⟨4, [("1", "")], false⟩, ⟨5, [(":one:", "")], false⟩],
    around ["🇫🇷 hi", ":flag_fr: hi", "hi 🇷🇸", "hi 🇫🇷🇸", "hi 🇫🇷🇷🇸", "🇫🇷🇸", "🇫 hi", "🇫🇸 hi", "1 hi", "1️⃣ hi", "1⃣ hi", ":one: hi"]),
  -- The longest tag is the one with the most characters, and an emoji is one, however it is written.
  ([⟨1, [(":dragon:", "")], false⟩, ⟨2, [("", "-c")], false⟩, ⟨3, [("🐉🐉", "")], false⟩],
    around ["🐉 hi -c", ":dragon: hi -c", "🐉🐉 hi -c", ":dragon::dragon: hi -c"]),
  -- Tags saved with spaces, and one of nothing else (tyne-chat/tyne#1387).
  ([⟨1, [("", "aa")], false⟩, ⟨2, [("", "a ")], false⟩, ⟨3, [(" ", "")], false⟩, ⟨4, [("D: ", "")], false⟩],
    around ["aa", "a", "b aa", "baa", "ba", "D:", "D: b", "D:b", "b"]),
  -- As long in all: the longer prefix. As long on both sides cannot happen with two tags.
  ([⟨1, [("#", "#")], false⟩, ⟨2, [("##", "")], false⟩, ⟨3, [("", "##")], false⟩],
    around ["##a#", "#a##", "##a##", "##", "###", "####", "#a#"])]

def table : List String :=
  groups.flatMap fun (people, texts) =>
    groupLine people :: texts.flatMap fun text =>
      [caseLine people text none false, caseLine people text none true,
        caseLine people text (some people.head!.id) false]

/-! ## Random cases -/

structure Dice where
  state : UInt64

def Dice.roll (d : Dice) (sides : Nat) : Nat × Dice :=
  let next := d.state * 6364136223846793005 + 1442695040888963407
  ((next >>> 33).toNat % sides, ⟨next⟩)

def pick (d : Dice) (from_ : Array String) : String × Dice :=
  let (i, d) := d.roll from_.size
  (from_[i]!, d)

/-- Up to `most` pieces, one after the other. -/
def pieces (d : Dice) (from_ : Array String) (most : Nat) : String × Dice := Id.run do
  let (n, d') := d.roll (most + 1)
  let mut d := d'
  let mut s := ""
  for _ in [0:n] do
    let (p, d') := pick d from_
    s := s ++ p; d := d'
  return (s, d)

def signs : Array String :=
  #["q", "k", "Q", " ", "-", ":", "\\", "[", "]", "🐉", ":dragon:", "🦊", ":fox:", ":fox_face:", "👍", ":+1:", ":thumbsup:",
    "👍🏽", ":thumbsup::skin-tone-3:", ":+1::skin-tone-3:", ":skin-tone-3:", "❤️", "❤", ":heart:", "🧔🏻‍♂️",
    ":man_beard::skin-tone-1:", "🧔", "🖐🏻", ":hand_splayed::skin-tone-1:", "🇫", "🇷", "🇸", ":flag_fr:", "1", "1️⃣", ":one:",
    "\uFE0F", "\u200D", "\u20E3", "🏽", "♂", "é", "\u00A0", "\n"]

def randomGroup (d : Dice) (cases : Nat) : List String × Dice := Id.run do
  let mut d := d
  -- A few signs per group, so that tags and texts meet.
  let mut few := #[]
  for _ in [0:4] do
    let (s, d') := pick d signs
    few := few.push s; d := d'
  let (n, d') := d.roll 4
  d := d'
  let mut people : List Someone := []
  let mut sides := few
  for i in [0:n + 1] do
    let mut tags := []
    let (count, d') := d.roll 3
    d := d'
    for _ in [0:count] do
      let (pre, d1) := pieces d few 2
      let (suf, d2) := pieces d1 few 2
      d := d2
      sides := (sides.push pre).push suf
      tags := (pre, suf) :: tags
    let (off, d') := d.roll 8
    let (gap, d'') := d'.roll 50
    d := d''
    people := ⟨(n + 1 - i) * 50 + gap, tags, off == 0⟩ :: people
  let mut lines := [groupLine people]
  for _ in [0:cases] do
    let (text, d1) := pieces d sides 4
    let (who, d2) := d1.roll (people.length + 2)
    let (bare, d3) := d2.roll 2
    d := d3
    -- One number past the list: an id that is nobody's, as of a deleted persona.
    let selected := if who == 0 then none else some ((people[who - 1]?.map (·.id)).getD 7)
    lines := caseLine people text selected (bare == 0) :: lines
  return (lines.reverse, d)

def header (what : String) : String :=
  let names := emojis.flatMap fun (emoji, names) => names.map fun name => s!"{quote name}: {quote emoji}"
  s!"\{\"about\": {quote what}, \"emoji\": \{{", ".intercalate names}}}"

def main (args : List String) : IO Unit := do
  let out ← IO.getStdout
  match args.filterMap String.toNat? with
  | [seed, count] =>
    out.putStrLn (header s!"Random cases, seed {seed}.")
    let mut d : Dice := ⟨seed.toUInt64⟩
    for _ in [0:(count + 19) / 20] do
      let (lines, d') := randomGroup d 20
      d := d'
      for line in lines do out.putStrLn line
  | _ =>
    out.putStrLn (header "Generated by formal/Cases.lean, do not edit: run formal/run.sh. tyne-mobile has a copy.")
    for line in table do out.putStrLn line
