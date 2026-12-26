-- SPDX-License-Identifier: AGPL-3.0-or-later

/-!
# The persona matcher

Who a message goes out as, and what is left of its text. This is `matchPersona` of
`src/domains/persona/PersonaMatcher.ts`, which tyne-mobile has again in Dart
(`lib/features/profile/domain/persona_matcher.dart`). What is proved about it is in `Proofs.lean`.

A text is a list of characters of any type `α`. In both apps an emoji is one character, however it is
written: 🐉 and `:dragon:` are the same one. That matters, because the message boxes write it differently:
the web's turns a typed `:dragon:` into 🐉, and the phone's picker writes `:dragon:` for a 🐉 that is tapped.
-/

namespace PersonaMatcher

/-- What the matcher has to know about the characters. The proofs hold for every choice of these. -/
structure Alphabet (α : Type) where
  /-- What a character means, however it is written: 🐉 for `:dragon:`, and itself for any other. -/
  plain : α → α
  /-- An emoji written as its name, `:dragon:`. -/
  isName : α → Bool
  /-- What `trim` takes off. -/
  isSpace : α → Bool
  space : α
  backslash : α

structure Tag (α : Type) where
  pre : List α
  suf : List α
deriving DecidableEq

structure Persona (α : Type) where
  id : Nat
  tags : List (Tag α)
  /-- "Auto tagging" is off: the tags are ignored, and in every other way it is like any persona. -/
  tagsOff : Bool := false

/-- Who the message goes out as, and its text. -/
inductive Outcome (α : Type) where
  /-- A tag names the persona. The text is without the tag. -/
  | tagged (id : Nat) (text : List α)
  /-- No tag: the selected persona. -/
  | selected (id : Nat) (text : List α)
  /-- No tag and nobody selected: the account. -/
  | account (text : List α)
  /-- A backslash sends as the account although a persona is selected. Two also end the selection. -/
  | escaped (text : List α) (endsSelection : Bool)
deriving DecidableEq

variable {α : Type} [DecidableEq α] (A : Alphabet α)

/-- What a text means. Texts are compared by this, and what is left of them is given back as it was written. -/
def read (text : List α) : List α := text.map A.plain

def trimStart (text : List α) : List α := text.dropWhile (A.isSpace ∘ A.plain)

def trim (text : List α) : List α := (trimStart A (trimStart A text).reverse).reverse

/-- One way for a tag to be in the text. -/
structure Candidate (α : Type) where
  id : Nat
  /-- What the two sides mean. -/
  pre : List α
  suf : List α
  /-- The tag was saved with the name of an emoji in it. -/
  named : Bool
  said : List α
deriving DecidableEq

/--
What a message says besides the tag, or `none` when the tag is not in it. The tag stands at the ends of the
text, and spaces around it do not count. When nothing else is said, it only counts if `bareOk`. `pre` and
`suf` are what the two sides mean.
-/
def fit (text : List α) (bareOk : Bool) (pre suf : List α) : Option (List α) :=
  let body := trim A text
  if pre.isPrefixOf (read A body) && suf.isSuffixOf (read A body) && decide (pre.length + suf.length ≤ body.length) then
    let said := trim A ((body.drop pre.length).take (body.length - pre.length - suf.length))
    if said.isEmpty && !bareOk then none else some said
  else none

/-- The way for one tag of the persona `id` to be in the text. Spaces at a tag's ends do not count. -/
def tagCandidate (text : List α) (bareOk : Bool) (id : Nat) (tag : Tag α) : Option (Candidate α) :=
  let pre := trim A tag.pre
  let suf := trim A tag.suf
  if pre.isEmpty && suf.isEmpty then none
  else
    (fit A text bareOk (read A pre) (read A suf)).map fun said =>
      ⟨id, read A pre, read A suf, (pre ++ suf).any A.isName, said⟩

def candidates (text : List α) (bareOk : Bool) (personas : List (Persona α)) : List (Candidate α) :=
  personas.flatMap fun persona =>
    if persona.tagsOff then [] else persona.tags.filterMap (tagCandidate A text bareOk persona.id)

/--
`a` may come before `b`: the longer tag, then the longer prefix, then a tag saved with the emoji itself
rather than its name, then the older persona (ids grow with time).
-/
def before (a b : Candidate α) : Bool :=
  let total (c : Candidate α) := c.pre.length + c.suf.length
  if total a ≠ total b then decide (total b < total a)
  else if a.pre.length ≠ b.pre.length then decide (b.pre.length < a.pre.length)
  else if a.named ≠ b.named then b.named
  else decide (a.id ≤ b.id)

/-- The candidate that wins: sort, take the first. -/
def winner (text : List α) (bareOk : Bool) (personas : List (Persona α)) : Option (Candidate α) :=
  ((candidates A text bareOk personas).mergeSort before).head?

def dropOneSpace (text : List α) : List α :=
  if (read A text).head? = some A.space then text.drop 1 else text

/-- The backslash commands. They mean something only while a persona is selected. Spaces around the text do not count. -/
def escape (text : List α) : Option (Outcome α) :=
  let body := trim A text
  if [A.backslash, A.backslash].isPrefixOf (read A body) then some (.escaped (dropOneSpace A (body.drop 2)) true)
  else if [A.backslash].isPrefixOf (read A body) then some (.escaped (dropOneSpace A (body.drop 1)) false)
  else none

/--
`matchPersona`. `bareOk`: a tag with nothing else counts, because the message has an attachment, or
because the caller asks for it (`hasAttachments || allowEmptyContent`). `selected` is the latched persona.
The composer asks with the text as it is typed and sends it without the spaces around it, so those must not
matter (tyne-chat/tyne#1395).
-/
def matchPersona (text : List α) (personas : List (Persona α)) (selected : Option Nat) (bareOk : Bool) :
    Outcome α :=
  let chosen := selected.filter fun id => personas.any (·.id == id)
  match chosen.bind fun _ => escape A text with
  | some outcome => outcome
  | none =>
    match winner A text bareOk personas, chosen with
    | some c, _ => .tagged c.id c.said
    | none, some id => .selected id text
    | none, none => .account text

/-- `previewPersona`: who the composer shows while somebody types. -/
def previewPersona (text : List α) (personas : List (Persona α)) (selected : Option Nat) : Outcome α :=
  matchPersona A text personas selected true

end PersonaMatcher
