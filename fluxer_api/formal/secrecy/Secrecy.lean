/-
SPDX-License-Identifier: AGPL-3.0-or-later
-/
module

public import Veil

-- The solver is believed. `run.sh kernel` switches this off, and Lean checks the solver's proofs too.
set_option veil.smt.trust true

/-! # Bob cannot tell

If Bob may not see a message, everything that he gets is the same whether the server has that message or not.

There are two servers here, `left` and `right`, and Bob asks both the same things. What he may see happens on both.
What he may not see (a message that is sent, edited or deleted) happens on one of them, whenever it likes, or on both with
other words. `wordsDiffer` becomes true when he gets other words from one than from the other, and `idsDiffer` when he
can tell from an id or an error that a message is there. Both must stay false.

So a sentence about two runs has become an ordinary promise about one run of a pair.

"Until he is let in": a channel may be opened to him when what he can read from then on is the same on both. Others do
the same on both where Bob can see it: that Alice repeats a secret in public is not for the server to prevent.

README.md says how to run it, and what it leaves out. -/

veil module Secrecy

type msg
type channel
type text
type req
enum world = { left, right }

instantiate tot : TotalOrder msg
open TotalOrder

/-! ## The rules, each of which can be switched off -/
-- Live events
immutable individual liveFiltered : Bool       -- one goes to those who may see its channel
immutable individual editsFiltered : Bool      -- one about an old message only to those who may read that message
immutable individual bulkFiltered : Bool       -- the same when many are deleted at once
immutable individual hidesQuoted : Bool        -- a reply brings the original only to those who may read that
-- Questions and answers
immutable individual asksAccess : Bool         -- a question is taken only after a look at Bob's access
immutable individual checksLast : Bool         -- and his access counts when the answer leaves
immutable individual forwardChecks : Bool      -- only what he may read can be forwarded
immutable individual probeFiltered : Bool      -- to edit or delete what he may not read says "unknown message"
-- Lists of channels
immutable individual listsFiltered : Bool      -- they have only those that he may see
immutable individual pointerFollows : Bool     -- and "last message" is the last one that he may read

/-! ## The two servers, and Bob -/
function place : msg → channel
relation fresh : msg → Bool                    -- newer than the server's history cutoff
relation says : world → msg → text → Bool
relation there : world → msg → Bool
relation pointer : world → channel → msg → Bool
relation view : channel → Bool
relation hist : channel → Bool                 -- Read Message History
relation waiting : req → channel → Bool        -- a question that was let through, and not answered yet
relation full : req → Bool                     -- let through with the history
relation forwards : req → Bool
individual wordsDiffer : Bool
individual idsDiffer : Bool

#gen_state

-- what the proof is about. `run.sh questions` takes this line out, and one of the rules
assumption [rules] liveFiltered ∧ editsFiltered ∧ bulkFiltered ∧ hidesQuoted ∧ asksAccess ∧ checksLast ∧ forwardChecks ∧ probeFiltered ∧ listsFiltered ∧ pointerFollows

ghost relation readable (m : msg) := view (place m) ∧ (hist (place m) ∨ fresh m)
ghost relation otherWords (m : msg) := ∃ t, says left m t ≠ says right m t
ghost relation newest (w : world) (c : channel) (m : msg) :=
  place m = c ∧ readable m ∧ there w m ∧ ∀ n, (place n = c ∧ readable n ∧ there w n) → le n m
-- what an answer to `r` has in it
ghost relation given (r : req) (c : channel) (m : msg) :=
  place m = c ∧ (full r ∨ fresh m) ∧
  (checksLast → view c ∧ (hist c ∨ fresh m ∨ (forwards r ∧ ¬ forwardChecks)))

-- Any messages in any channels, before or after the cutoff
after_init {
  place := *
  fresh := *
  says W M T := false
  there W M := false
  pointer W C M := false
  view C := false
  hist C := false
  waiting R C := false
  full R := false
  forwards R := false
  wordsDiffer := false
  idsDiffer := false
}

/-! ## What Bob may see: the same on both -/

-- He gets `m` with its words at once, and with a reply the original `q`.
action sendOpen (m : msg) (t : text) (reply : Bool) (q : msg) {
  require view (place m)
  require ¬ there left m ∧ ¬ there right m
  require reply → place q = place m ∧ q ≠ m
  if reply ∧ (hidesQuoted → readable q) ∧ otherWords q then
    wordsDiffer := true
  says W m T := decide (T = t)
  there W m := true
  pointer W C M := if C = place m then decide (M = m) else pointer W C M
}

action editOpen (m : msg) (t : text) (reply : Bool) (q : msg) {
  require readable m
  require there left m ∧ there right m
  require reply → place q = place m ∧ q ≠ m
  if reply ∧ (hidesQuoted → readable q) ∧ otherWords q then
    wordsDiffer := true
  says W m T := decide (T = t)
}

action deleteOpen (m : msg) {
  require readable m
  require there left m ∧ there right m
  says W m T := false
  there W m := false
}

/-! ## What he may not see: on one of the two -/

action sendHidden (w : world) (m : msg) (t : text) {
  require ¬ view (place m)
  require ¬ there w m
  says w m T := decide (T = t)
  there w m := true
  pointer w C M := if C = place m then decide (M = m) else pointer w C M
  if ¬ liveFiltered then
    wordsDiffer := true
}

action editHidden (w : world) (m : msg) (t : text) {
  require ¬ readable m
  require there w m
  says w m T := decide (T = t)
  if ¬ liveFiltered ∨ (¬ editsFiltered ∧ view (place m)) then
    wordsDiffer := true
}

action deleteHidden (w : world) (m : msg) (bulk : Bool) {
  require ¬ readable m
  require there w m
  says w m T := false
  there w m := false
  if ¬ liveFiltered ∨ (view (place m) ∧ ((bulk ∧ ¬ bulkFiltered) ∨ (¬ bulk ∧ ¬ editsFiltered))) then
    idsDiffer := true
}

/-! ## Access: taken and given at any time -/

action change (c : channel) (v : Bool) (h : Bool) {
  require ∀ m, (place m = c ∧ v ∧ (h ∨ fresh m)) → (there left m ↔ there right m)
  require ∀ m t, (place m = c ∧ v ∧ (h ∨ fresh m)) → (says left m t ↔ says right m t)
  view c := v
  hist c := h
}

/-! ## Bob asks -/

-- A page, one message, the pins, a search, or a forward to himself: first his access, then the words.
action ask (r : req) (c : channel) (forward : Bool) {
  require ∀ d, ¬ waiting r d
  require asksAccess → view c
  waiting r c := true
  full r := decide (hist c ∨ (forward ∧ ¬ forwardChecks))
  forwards r := forward
}

action answer (r : req) (c : channel) {
  require waiting r c
  if ∃ m, given r c m ∧ otherWords m then
    wordsDiffer := true
  waiting r c := false
}

-- Edits or deletes what is not his: "you may not" says that it is there, "unknown message" does not.
action probe (m : msg) {
  require view (place m)
  if (probeFiltered → readable m) ∧ there left m ≠ there right m then
    idsDiffer := true
}

-- The list of channels, at the start, over HTTP and when a channel is opened to him
action list (c : channel) {
  require listsFiltered → view c
  if (¬ pointerFollows ∧ ∃ m, pointer left c m ≠ pointer right c m) ∨
     (pointerFollows ∧ ∃ m, newest left c m ∧ ¬ newest right c m) ∨
     (pointerFollows ∧ ∃ m, newest right c m ∧ ¬ newest left c m) then
    idsDiffer := true
}

/-! ## The theorems -/

safety [same_words] ¬ wordsDiffer
safety [same_ids] ¬ idsDiffer

/-! ## Why they hold -/

-- What Bob may read right now is the same on both.
invariant [readable_there] readable M → (there left M ↔ there right M)
invariant [readable_says] readable M → (says left M T ↔ says right M T)

#gen_spec

#check_invariants

-- the model as a program, for recorded runs of the code
#gen_executable

end Secrecy
