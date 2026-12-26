-- SPDX-License-Identifier: AGPL-3.0-or-later
import PersonaMatcher.Model

/-!
# What is proved about the persona matcher

For every alphabet, text and list of personas:

- `order_never_matters`: who speaks, and what is said, does not depend on the order of the personas.
- `spelling_never_matters`: nor on how the emoji in the text are written, as 🐉 or as `:dragon:`.
- `spaces_never_matter`: nor on spaces around the message.
- `only_the_tag_is_taken`: a match takes nothing out of the text but the tag and spaces next to it.
- `a_tag_is_heard`: a tag that is in the text, in any spelling, is matched, by its persona or by one with a
  better claim.
- `winner_first`: nobody has a better claim than who speaks: a longer tag, a longer prefix, a tag saved with the
  emoji itself, an older persona.
- `selected_speaks`: a selected persona never turns into the account, unless the message starts with a backslash.
- `backslash_is_text`: with nobody selected, a backslash is plain text.
- `preview_is_send`: the composer shows who will speak, unless the message is nothing but a tag.

The lemmas come first, these statements after them.
-/

namespace PersonaMatcher

variable {α : Type} [DecidableEq α] {A : Alphabet α} {text : List α} {bareOk : Bool}
variable {personas : List (Persona α)}

/-! ## Lemmas -/

omit [DecidableEq α] in
/-- A list that starts with `pre`, ends with `suf` and has room for both has something between them. -/
theorem split_ends {body pre suf : List α} (hp : pre <+: body) (hs : suf <:+ body)
    (room : pre.length + suf.length ≤ body.length) :
    body = pre ++ (body.drop pre.length).take (body.length - pre.length - suf.length) ++ suf := by
  obtain ⟨rest, rfl⟩ := hp
  have : suf <:+ rest :=
    List.suffix_of_suffix_length_le hs (List.suffix_append pre rest) (by simp at room; omega)
  obtain ⟨between, rfl⟩ := this
  have : (pre ++ (between ++ suf)).length - pre.length - suf.length = between.length := by
    simp only [List.length_append]; omega
  rw [this]; simp

/-- What it means that `fit` finds a tag. -/
theorem fit_spec {pre suf said : List α} (h : fit A text bareOk pre suf = some said) :
    ∃ front between back, trim A text = front ++ between ++ back ∧ read A front = pre ∧ read A back = suf ∧
      said = trim A between := by
  simp only [fit] at h
  split at h
  case isFalse => cases h
  case isTrue c =>
    simp only [Bool.and_eq_true, List.isPrefixOf_iff_prefix, List.isSuffixOf_iff_suffix,
      decide_eq_true_eq] at c
    obtain ⟨⟨hp, hs⟩, room⟩ := c
    have len : (read A (trim A text)).length = (trim A text).length := by simp [read]
    have ends := split_ends hp hs (by omega)
    refine ⟨(trim A text).take pre.length,
      ((trim A text).drop pre.length).take ((trim A text).length - pre.length - suf.length),
      (trim A text).drop ((trim A text).length - suf.length), ?_, ?_, ?_, ?_⟩
    · have : (trim A text).length - suf.length =
          pre.length + ((trim A text).length - pre.length - suf.length) := by omega
      rw [this, List.append_assoc, ← List.drop_drop, List.take_append_drop, List.take_append_drop]
    · rw [read, List.map_take]; exact (List.prefix_iff_eq_take.mp hp).symm
    · rw [read, List.map_drop]
      have := List.suffix_iff_eq_drop.mp hs
      rw [len] at this; exact this.symm
    · split at h
      · cases h
      · exact (Option.some.inj h).symm

omit [DecidableEq α] in
/-- `trim` looks only at what the characters mean. -/
theorem read_trim (part : List α) :
    read A (trim A part) =
      (((read A part).dropWhile A.isSpace).reverse.dropWhile A.isSpace).reverse := by
  simp only [read, trim, trimStart, List.map_reverse, ← List.dropWhile_map]

/-- Where a candidate comes from. -/
theorem candidate_spec {c : Candidate α} (h : c ∈ candidates A text bareOk personas) :
    fit A text bareOk c.pre c.suf = some c.said ∧
    ∃ persona ∈ personas, persona.id = c.id ∧ persona.tagsOff = false ∧
      ∃ tag ∈ persona.tags, c.pre = read A (trim A tag.pre) ∧ c.suf = read A (trim A tag.suf) := by
  simp only [candidates, List.mem_flatMap] at h
  obtain ⟨persona, hp, h⟩ := h
  split at h
  case isTrue => simp at h
  case isFalse on =>
    simp only [List.mem_filterMap, tagCandidate] at h
    obtain ⟨tag, ht, h⟩ := h
    split at h
    case isTrue => simp at h
    case isFalse =>
      simp only [Option.map_eq_some_iff] at h
      obtain ⟨said, hfit, rfl⟩ := h
      exact ⟨hfit, persona, hp, rfl, by simpa using on, tag, ht, rfl, rfl⟩

omit [DecidableEq α] in
/-- `before` in numbers, for `omega`. -/
theorem before_iff (a b : Candidate α) : before a b ↔
    b.pre.length + b.suf.length < a.pre.length + a.suf.length ∨
    b.pre.length + b.suf.length = a.pre.length + a.suf.length ∧ (b.pre.length < a.pre.length ∨
      b.pre.length = a.pre.length ∧ (a.named.toNat < b.named.toNat ∨
        a.named.toNat = b.named.toNat ∧ a.id ≤ b.id)) := by
  simp only [before]
  cases a.named <;> cases b.named <;> repeat' split
  all_goals simp_all <;> omega

omit [DecidableEq α] in
theorem before_trans (a b c : Candidate α) : before a b → before b c → before a c := by
  simp only [before_iff]; omega

omit [DecidableEq α] in
theorem before_total (a b : Candidate α) : before a b || before b a := by
  simp only [Bool.or_eq_true, before_iff]; omega

/-- Two candidates of one text that neither beats the other are the same candidate. -/
theorem before_antisymm {a b : Candidate α} {people : List (Persona α)}
    (ha : a ∈ candidates A text bareOk personas) (hb : b ∈ candidates A text bareOk people)
    (hab : before a b) (hba : before b a) : a = b := by
  have fa := (candidate_spec ha).1
  have fb := (candidate_spec hb).1
  rw [before_iff] at hab hba
  have lp : a.pre.length = b.pre.length := by omega
  have ls : a.suf.length = b.suf.length := by omega
  have hw : a.named = b.named := by
    have : a.named.toNat = b.named.toNat := by omega
    revert this; cases a.named <;> cases b.named <;> simp
  have hi : a.id = b.id := by omega
  obtain ⟨fa1, ma, ba, ea, pa, sa, _⟩ := fit_spec fa
  obtain ⟨fb1, mb, bb, eb, pb, sb, _⟩ := fit_spec fb
  have same : a.pre ++ read A ma ++ a.suf = b.pre ++ read A mb ++ b.suf := by
    have := congrArg (read A) (ea.symm.trans eb)
    simpa only [read, List.map_append, ← pa, ← sa, ← pb, ← sb] using this
  have hp : a.pre = b.pre := (List.append_inj (by simpa using same) lp).1
  have hs : a.suf = b.suf := (List.append_inj' same ls).2
  have : a.said = b.said := by
    rw [hp, hs] at fa; exact Option.some.inj (fa.symm.trans fb)
  cases a; cases b; simp_all

theorem candidates_perm {people : List (Persona α)} (perm : personas.Perm people) :
    (candidates A text bareOk personas).Perm (candidates A text bareOk people) :=
  perm.flatMap_right _

/-- A tag that decided came from the winner: a backslash command never names a persona. -/
theorem tagged_by_winner {selected : Option Nat} {id : Nat} {said : List α}
    (h : matchPersona A text personas selected bareOk = .tagged id said) :
    ∃ c, winner A text bareOk personas = some c ∧ c.id = id ∧ c.said = said := by
  simp only [matchPersona] at h
  split at h
  case h_1 o e =>
    obtain ⟨_, _, e⟩ := Option.bind_eq_some_iff.mp e
    simp only [escape] at e
    repeat' split at e
    all_goals simp_all
  case h_2 =>
    split at h
    case h_1 c hc => exact ⟨c, hc, by simpa using h⟩
    all_goals cases h

/-- Without `bareOk` the candidates are the same ones, less those that say nothing. -/
theorem candidates_without_bare :
    candidates A text false personas =
      (candidates A text true personas).filter fun c => !c.said.isEmpty := by
  have hfit : ∀ pre suf, fit A text false pre suf = (fit A text true pre suf).filter (!·.isEmpty) := by
    intro pre suf
    simp only [fit]
    repeat' split
    all_goals simp_all [Option.filter]
  simp only [candidates, List.filter_flatMap]
  congr 1; funext persona
  split
  · rfl
  · simp only [List.filter_filterMap]
    congr 1; funext tag
    simp only [tagCandidate]
    split
    · rfl
    · rw [hfit]
      cases fit A text true (read A (trim A tag.pre)) (read A (trim A tag.suf)) <;> simp [Option.filter]
      split <;> simp_all

/-! ## The statements -/

/-- Nobody has a better claim than the winner. -/
theorem winner_first {c d : Candidate α} (h : winner A text bareOk personas = some c)
    (hd : d ∈ candidates A text bareOk personas) : before c d := by
  have sorted := List.pairwise_mergeSort before_trans before_total (candidates A text bareOk personas)
  have hd' := (List.mergeSort_perm (candidates A text bareOk personas) before).mem_iff.mpr hd
  simp only [winner] at h
  generalize (candidates A text bareOk personas).mergeSort before = l at *
  cases l with
  | nil => simp at h
  | cons x xs =>
    obtain rfl : x = c := by simpa using h
    rcases List.mem_cons.mp hd' with rfl | m
    · simpa using before_total d d
    · exact (List.pairwise_cons.mp sorted).1 d m

theorem winner_mem {c : Candidate α} (h : winner A text bareOk personas = some c) :
    c ∈ candidates A text bareOk personas :=
  (List.mergeSort_perm _ _).mem_iff.mp (List.mem_of_head? h)

theorem winner_perm {people : List (Persona α)} (perm : personas.Perm people) :
    winner A text bareOk personas = winner A text bareOk people := by
  simp only [winner]
  congr 1
  refine List.Perm.eq_of_pairwise (le := fun a b => before a b) ?_
    (List.pairwise_mergeSort before_trans before_total _)
    (List.pairwise_mergeSort before_trans before_total _)
    ((List.mergeSort_perm _ _).trans ((candidates_perm perm).trans (List.mergeSort_perm _ _).symm))
  intro a b ha hb hab hba
  exact before_antisymm ((List.mergeSort_perm _ _).mem_iff.mp ha) ((List.mergeSort_perm _ _).mem_iff.mp hb) hab hba

/-- Who speaks, and what is said, does not depend on the order of the personas. -/
theorem order_never_matters {people : List (Persona α)} (perm : personas.Perm people)
    (selected : Option Nat) :
    matchPersona A text personas selected bareOk = matchPersona A text people selected bareOk := by
  have : (fun id => personas.any (·.id == id)) = fun id => people.any (·.id == id) :=
    funext fun _ => perm.any_eq
  simp only [matchPersona, winner_perm perm, this]

/-- A match takes nothing out of the text but the tag of a persona whose tags are on, and spaces. -/
theorem only_the_tag_is_taken {selected : Option Nat} {id : Nat} {said : List α}
    (h : matchPersona A text personas selected bareOk = .tagged id said) :
    ∃ persona ∈ personas, persona.id = id ∧ persona.tagsOff = false ∧
      ∃ tag ∈ persona.tags, ∃ front between back, trim A text = front ++ between ++ back ∧
        read A front = read A (trim A tag.pre) ∧ read A back = read A (trim A tag.suf) ∧
        said = trim A between := by
  obtain ⟨c, hc, rfl, rfl⟩ := tagged_by_winner h
  obtain ⟨hfit, persona, hp, hid, on, tag, ht, hpre, hsuf⟩ := candidate_spec (winner_mem hc)
  obtain ⟨front, between, back, htext, hfront, hback, hsaid⟩ := fit_spec hfit
  exact ⟨persona, hp, hid, on, tag, ht, front, between, back, htext, hfront.trans hpre, hback.trans hsuf, hsaid⟩

/--
A tag that is in the text is heard, however its emoji are written: its persona speaks, or one with a better
claim. Without this, a matcher that never matches would satisfy the rest.
-/
theorem a_tag_is_heard {persona : Persona α} (here : persona ∈ personas) (on : persona.tagsOff = false)
    {tag : Tag α} (has : tag ∈ persona.tags) {front said back : List α}
    (real : trim A tag.pre ≠ [] ∨ trim A tag.suf ≠ []) (says : trim A said ≠ [])
    (starts : read A front = read A (trim A tag.pre)) (ends : read A back = read A (trim A tag.suf))
    (typed : trim A text = front ++ said ++ back)
    {selected : Option Nat} (plain : selected = none ∨ escape A text = none) :
    ∃ c, matchPersona A text personas selected bareOk = .tagged c.id c.said ∧
      before c ⟨persona.id, read A front, read A back, (trim A tag.pre ++ trim A tag.suf).any A.isName,
        trim A said⟩ := by
  have mem : (⟨persona.id, read A front, read A back, (trim A tag.pre ++ trim A tag.suf).any A.isName,
      trim A said⟩ : Candidate α) ∈ candidates A text bareOk personas := by
    have hfit : fit A text bareOk (read A front) (read A back) = some (trim A said) := by
      have hr : read A (trim A text) = read A front ++ read A said ++ read A back := by simp [typed, read]
      have hp : read A front <+: read A (trim A text) := ⟨read A said ++ read A back, by simp [hr]⟩
      have hs : read A back <:+ read A (trim A text) := ⟨read A front ++ read A said, by simp [hr]⟩
      have lf : (read A front).length = front.length := by simp [read]
      have lb : (read A back).length = back.length := by simp [read]
      have hl : (trim A text).length = front.length + said.length + back.length := by
        rw [typed]; simp only [List.length_append]
      have mid : ((trim A text).drop (read A front).length).take
          ((trim A text).length - (read A front).length - (read A back).length) = said := by
        have : (trim A text).length - front.length - back.length = said.length := by omega
        rw [lf, lb, this, typed]; simp
      have room : (read A front).length + (read A back).length ≤ (trim A text).length := by omega
      simp [fit, mid, says, room, List.isPrefixOf_iff_prefix, List.isSuffixOf_iff_suffix, hp, hs]
    simp only [candidates, List.mem_flatMap]
    refine ⟨persona, here, ?_⟩
    simp only [on, Bool.false_eq_true, ite_false, List.mem_filterMap]
    refine ⟨tag, has, ?_⟩
    have : ((trim A tag.pre).isEmpty && (trim A tag.suf).isEmpty) = false := by
      rcases real with r | r <;> simp [r]
    simp only [tagCandidate, this, Bool.false_eq_true, ite_false, ← starts, ← ends, hfit, Option.map_some]
  cases hw : winner A text bareOk personas with
  | none =>
    simp only [winner, List.head?_eq_none_iff] at hw
    have := (List.mergeSort_perm (candidates A text bareOk personas) before).mem_iff.mpr mem
    simp [hw] at this
  | some c =>
    refine ⟨c, ?_, winner_first hw mem⟩
    have : ((selected.filter fun id => personas.any (·.id == id)).bind fun _ => escape A text) = none := by
      rcases plain with rfl | e
      · rfl
      · simp [e]
    simp only [matchPersona, this, hw]

/-! Two texts that mean the same: `same : read A text = read A text'`. -/

omit [DecidableEq α] in
theorem trim_same {part part' : List α} (same : read A part = read A part') :
    read A (trim A part) = read A (trim A part') := by
  rw [read_trim, read_trim, same]

omit [DecidableEq α] in
theorem length_same {part part' : List α} (same : read A part = read A part') : part.length = part'.length := by
  simpa [read] using congrArg List.length same

theorem fit_same {text' : List α} (same : read A text = read A text') (pre suf : List α) :
    (fit A text bareOk pre suf).map (read A) = (fit A text' bareOk pre suf).map (read A) := by
  have body := trim_same same
  have len := length_same body
  have said : read A (trim A (((trim A text).drop pre.length).take
      ((trim A text).length - pre.length - suf.length))) =
      read A (trim A (((trim A text').drop pre.length).take
        ((trim A text').length - pre.length - suf.length))) := by
    apply trim_same
    simp only [read, List.map_take, List.map_drop] at body ⊢
    rw [body, len]
  rw [len] at said
  simp only [fit, body, len]
  generalize trim A (((trim A text).drop pre.length).take _) = s at said ⊢
  generalize trim A (((trim A text').drop pre.length).take _) = s' at said ⊢
  have empty : s.isEmpty = s'.isEmpty := by
    have := length_same said; cases s <;> cases s' <;> simp_all
  rw [empty]
  repeat' split
  all_goals simp [said]

/-- A candidate with what is said reduced to its meaning. -/
def Candidate.read (A : Alphabet α) (c : Candidate α) : Candidate α := { c with said := PersonaMatcher.read A c.said }

theorem candidates_same {text' : List α} (same : read A text = read A text') :
    (candidates A text bareOk personas).map (Candidate.read A) =
      (candidates A text' bareOk personas).map (Candidate.read A) := by
  simp only [candidates, List.map_flatMap]
  congr 1; funext persona
  split
  · rfl
  · simp only [List.map_filterMap]
    congr 1; funext tag
    simp only [tagCandidate]
    split
    · rfl
    · have := fit_same (bareOk := bareOk) same (read A (trim A tag.pre)) (read A (trim A tag.suf))
      revert this
      cases fit A text bareOk (read A (trim A tag.pre)) (read A (trim A tag.suf)) <;>
        cases fit A text' bareOk (read A (trim A tag.pre)) (read A (trim A tag.suf)) <;>
        simp [Candidate.read]

theorem winner_same {text' : List α} (same : read A text = read A text') :
    (winner A text bareOk personas).map (Candidate.read A) =
      (winner A text' bareOk personas).map (Candidate.read A) := by
  have sorts : ∀ l : List (Candidate α),
      (l.mergeSort before).map (Candidate.read A) = (l.map (Candidate.read A)).mergeSort before :=
    fun l => List.map_mergeSort fun _ _ _ _ => rfl
  simp only [winner, ← List.head?_map, sorts, candidates_same same]

/-- An outcome with its text reduced to its meaning. -/
def Outcome.read (A : Alphabet α) : Outcome α → Outcome α
  | .tagged id text => .tagged id (PersonaMatcher.read A text)
  | .selected id text => .selected id (PersonaMatcher.read A text)
  | .account text => .account (PersonaMatcher.read A text)
  | .escaped text ends => .escaped (PersonaMatcher.read A text) ends

theorem escape_same {text' : List α} (same : read A text = read A text') :
    (escape A text).map (Outcome.read A) = (escape A text').map (Outcome.read A) := by
  have body := trim_same same
  have drops : ∀ n, read A (dropOneSpace A ((trim A text).drop n)) = read A (dropOneSpace A ((trim A text').drop n)) := by
    intro n
    have h : read A ((trim A text).drop n) = read A ((trim A text').drop n) := by
      simp only [read, List.map_drop] at body ⊢; rw [body]
    simp only [dropOneSpace, h]
    split
    · simp only [read, List.map_drop] at h ⊢; rw [h]
    · exact h
  simp only [escape, body]
  repeat' split
  all_goals simp only [Outcome.read, Option.map_some, Option.map_none, drops]

/--
How the emoji of a message are written changes nothing: `:dragon: hi` and `🐉 hi` go out as the same persona,
and what they say means the same. The two apps' message boxes write emoji differently.
-/
theorem spelling_never_matters {text' : List α} (same : read A text = read A text') (selected : Option Nat) :
    (matchPersona A text personas selected bareOk).read A = (matchPersona A text' personas selected bareOk).read A := by
  have hw := winner_same (bareOk := bareOk) (personas := personas) same
  have he := escape_same same
  simp only [matchPersona]
  cases selected.filter fun id => personas.any (·.id == id) with
  | none =>
    simp only [Option.bind_none]
    revert hw
    cases winner A text bareOk personas <;> cases winner A text' bareOk personas <;>
      simp_all [Outcome.read, Candidate.read]
  | some id =>
    simp only [Option.bind_some]
    revert hw he
    cases escape A text <;> cases escape A text' <;>
      cases winner A text bareOk personas <;> cases winner A text' bareOk personas <;>
      simp_all [Outcome.read, Candidate.read]

/-- A backslash command is a text that starts with a backslash, spaces aside. -/
theorem escape_iff : escape A text ≠ none ↔ (read A (trim A text)).head? = some A.backslash := by
  have one : [A.backslash].isPrefixOf (read A (trim A text)) = true ↔
      (read A (trim A text)).head? = some A.backslash := by
    cases read A (trim A text) with
    | nil => simp
    | cons x xs => simp only [List.isPrefixOf, List.head?_cons, Option.some.injEq]; simp; exact eq_comm
  have two : [A.backslash, A.backslash].isPrefixOf (read A (trim A text)) = true →
      (read A (trim A text)).head? = some A.backslash := fun h =>
    one.mp (List.isPrefixOf_iff_prefix.mpr ((List.prefix_append [A.backslash] [A.backslash]).trans
      (List.isPrefixOf_iff_prefix.mp h)))
  simp only [escape]
  repeat' split
  all_goals simp_all

/--
A selected persona speaks, unless a tag names another. Only a message that starts with a backslash, spaces aside,
goes out as the account. A backslash anywhere else is plain text.
-/
theorem selected_speaks {id : Nat} (here : ∃ persona ∈ personas, persona.id = id)
    (plain : (read A (trim A text)).head? ≠ some A.backslash) :
    matchPersona A text personas (some id) bareOk = .selected id text ∨
      ∃ who said, matchPersona A text personas (some id) bareOk = .tagged who said := by
  have none_ : escape A text = none := Classical.byContradiction fun h => plain (escape_iff.mp h)
  have chosen : (some id).filter (fun id => personas.any (·.id == id)) = some id := by
    simpa [Option.filter] using here
  simp only [matchPersona, chosen, Option.bind_some, none_]
  cases winner A text bareOk personas with
  | none => exact .inl rfl
  | some c => exact .inr ⟨c.id, c.said, rfl⟩

/-- With nobody selected, a backslash is plain text: what is not tagged goes out as it was typed. -/
theorem backslash_is_text :
    matchPersona A text personas none bareOk = .account text ∨
      ∃ who said, matchPersona A text personas none bareOk = .tagged who said := by
  simp only [matchPersona, Option.filter_none, Option.bind_none]
  cases winner A text bareOk personas with
  | none => exact .inl rfl
  | some c => exact .inr ⟨c.id, c.said, rfl⟩

/-! Spaces around the text. -/

omit [DecidableEq α] in
theorem trimStart_done {part : List α} (first : ∀ x, part.head? = some x → A.isSpace (A.plain x) = false) :
    trimStart A part = part := by
  cases part with
  | nil => rfl
  | cons x xs => simp [trimStart, first x rfl]

omit [DecidableEq α] in
theorem trimStart_first (part : List α) : ∀ x, (trimStart A part).head? = some x → A.isSpace (A.plain x) = false := by
  induction part with
  | nil => simp [trimStart]
  | cons y ys ih =>
    intro x hx
    cases hy : A.isSpace (A.plain y) with
    | true => exact ih x (by simpa [trimStart, hy] using hx)
    | false =>
      have : y = x := by simpa [trimStart, hy] using hx
      exact this ▸ hy

omit [DecidableEq α] in
theorem trim_trim (part : List α) : trim A (trim A part) = trim A part := by
  have inside : trim A part <+: trimStart A part := by
    have : trimStart A (trimStart A part).reverse <:+ (trimStart A part).reverse := List.dropWhile_suffix _
    simpa [trim] using List.reverse_prefix.mpr this
  have start : trimStart A (trim A part) = trim A part := by
    refine trimStart_done fun x hx => trimStart_first part x ?_
    obtain ⟨rest, h⟩ := inside
    rw [← h]
    cases ht : trim A part with
    | nil => simp [ht] at hx
    | cons y ys => simpa [ht] using hx
  have stop : trimStart A (trim A part).reverse = (trim A part).reverse := by
    simp only [trim, List.reverse_reverse]
    exact trimStart_done (trimStart_first _)
  conv => lhs; rw [trim, start, stop, List.reverse_reverse]

/-- An outcome with its text as it is sent, without the spaces around it. -/
def Outcome.trimmed (A : Alphabet α) : Outcome α → Outcome α
  | .tagged id said => .tagged id (trim A said)
  | .selected id said => .selected id (trim A said)
  | .account said => .account (trim A said)
  | .escaped said ends => .escaped (trim A said) ends

/--
Spaces around a message change nothing. The composer shows who will speak for the text as it is typed, and the
message goes out without the spaces around it.
-/
theorem spaces_never_matter (selected : Option Nat) :
    (matchPersona A (trim A text) personas selected bareOk).trimmed A =
      (matchPersona A text personas selected bareOk).trimmed A := by
  have hw : winner A (trim A text) bareOk personas = winner A text bareOk personas := by
    have : tagCandidate A (trim A text) = tagCandidate A text := by
      funext bare id tag; simp only [tagCandidate, fit, trim_trim]
    simp only [winner, candidates, this]
  have he : escape A (trim A text) = escape A text := by simp only [escape, trim_trim]
  simp only [matchPersona, hw, he]
  split
  · rfl
  · split <;> simp only [Outcome.trimmed, trim_trim]

/--
The composer shows who will speak, as long as no tag is all there is in the message: what is sent is the text
without the spaces around it. (Sending a tag alone selects its persona instead; the apps do that before they
ask the matcher.)
-/
theorem preview_is_send {selected : Option Nat}
    (says : ∀ c ∈ candidates A text true personas, c.said ≠ []) :
    (matchPersona A (trim A text) personas selected bareOk).trimmed A =
      (previewPersona A text personas selected).trimmed A := by
  rw [spaces_never_matter]
  cases bareOk with
  | true => rfl
  | false =>
    have : candidates A text false personas = candidates A text true personas := by
      rw [candidates_without_bare, List.filter_eq_self]
      intro c hc; simpa using says c hc
    simp only [previewPersona, matchPersona, winner, this]

end PersonaMatcher
