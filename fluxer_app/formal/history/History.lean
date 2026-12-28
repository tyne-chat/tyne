/-
SPDX-License-Identifier: AGPL-3.0-or-later
-/
module

public import Veil

-- The solver is believed. `run.sh kernel` switches this off, and Lean checks the solver's proofs too.
set_option veil.smt.trust true

/-! # The history that the web app shows (tyne-chat/tyne#1405)

One channel on one device. The app keeps a stretch of the channel's history on the screen (`shown`), and what it cut
off on either side in two buffers (`above`: older, `below`: newer). Pages come over HTTP, news over the gateway, in
any order. The theorems say that whatever happens, no message is missing between two that are shown.

A message is known by its place in the order of ids, and there is no limit on how many there are. Sizes are left
out: a page is a stretch of any length, a cut is anywhere. So is the connection: losing it only delays what comes,
unless a new session starts. Edits have a model of their own (`../tla/Shown.tla`).

README.md says how to run it, how to read it, and what it leaves out. -/

veil module History

type msg
type req
instantiate tot : TotalOrder msg
open TotalOrder

enum Stage = {free, asked, answered}
enum Kind = {whole, older, newer}       -- a page that becomes the window (the latest, around a message), or adds to it

/-! ## The fork's rules, each of which can be switched off -/
immutable individual pageMustFit : Bool     -- #212: a page is dropped if the window has moved on since
immutable individual pageKeepsNews : Bool   -- #1403: what was created since the page was asked for is added
immutable individual pageKeepsGone : Bool   -- #1403: what was deleted is left out
immutable individual oldPagesDropped : Bool -- #1406: a page asked for in an earlier session is dropped
immutable individual placed : Bool          -- #1424: a message goes to its place, if the window reaches there
immutable individual presentChecks : Bool   -- #1426: "jump to present" needs a loaded window, and keeps `moreAbove`

/-! ## The server -/
relation used : msg → Bool                  -- was ever posted
relation server : msg → Bool                -- is there now
relation coming : msg → Bool                -- its MESSAGE_CREATE is on the way
relation leaving : msg → Bool               -- its MESSAGE_DELETE is on the way
relation sending : msg → Bool               -- the app sent it, and the answer is on the way

/-! ## The window: `ChannelMessages.ts` -/
relation shown : msg → Bool
relation above : msg → Bool                 -- beforeBuffer
relation below : msg → Bool                 -- afterBuffer
individual aboveStart : Bool                -- beforeBuffer.isBoundary: the buffer begins where the channel does
individual belowEnd : Bool                  -- afterBuffer.isBoundary: the buffer ends where the channel does
individual ready : Bool
individual moreAbove : Bool                 -- hasMoreBefore: the channel goes on above what is shown
individual moreBelow : Bool                 -- hasMoreAfter
individual messy : Bool                     -- what is shown is not in order
relation gone : msg → Bool                  -- the deletions that the app remembers
relation again : msg → Bool                 -- what a page came too early for, about to be put in its place

/-! ## The app's requests for pages -/
function stage : req → Stage
function kind : req → Kind
function cursor : req → msg                 -- a page of what is older, or newer, than this one
relation page : req → msg → Bool
relation pageMoreAbove : req → Bool
relation pageMoreBelow : req → Bool
relation news : req → msg → Bool            -- created since the request was made
relation old : req → Bool                   -- made in an earlier session

#gen_state

-- the app as it is. `run.sh questions` takes this line out, and one of the rules
assumption [rules] pageMustFit ∧ pageKeepsNews ∧ pageKeepsGone ∧ oldPagesDropped ∧ placed ∧ presentChecks

ghost relation kept (m : msg) := shown m ∨ above m ∨ below m
-- the app has been told of it, or never will be
ghost relation known (m : msg) := server m ∧ ¬ coming m
-- the app should have it, if its window reaches there
ghost relation due (m : msg) := known m ∧ ¬ again m

after_init {
  used M := false; server M := false; coming M := false; leaving M := false; sending M := false
  shown M := false; above M := false; below M := false
  aboveStart := false; belowEnd := false
  ready := false; moreAbove := true; moreBelow := false; messy := false
  gone M := false; again M := false
  stage R := free; kind R := whole; page R M := false
  pageMoreAbove R := false; pageMoreBelow R := false
  news R M := false; old R := false
}

/-! ## What the server does -/

-- not in the order of the ids: a picture gets its id when its upload begins, and is stored when it is complete
action post (m : msg) (own : Bool) {
  require ¬ used m
  used m := true
  server m := true
  coming m := true
  sending m := own
}

action delete (m : msg) {
  require server m
  server m := false
  leaving m := true
}

/-! ## What the app hears -/

-- the rules of ForkMessagePlace.ts
procedure place (m : msg) {
  if ready ∧ ¬ placed then
    if moreBelow then
      belowEnd := false
    else
      messy := decide (messy ∨ (¬ shown m ∧ ∃ x, shown x ∧ ¬ le x m))
      shown m := true
      above m := false
      below m := false
  if ready ∧ placed ∧ ¬ kept m then
    if ∀ x, ¬ shown x then
      if moreAbove ∨ moreBelow then
        -- it cannot be compared with anything: the window is loaded again
        above M := false; below M := false
        ready := false
      else
        shown m := true
    else if (∀ x, shown x → le x m) ∧ moreBelow then
      -- it belongs below what is shown, so the buffer there no longer has everything
      belowEnd := false
      if ∃ x, below x ∧ ¬ le x m then
        below M := false
    else if (∀ x, shown x → le m x) ∧ moreAbove then
      aboveStart := false
      if ∃ x, above x ∧ ¬ le m x then
        above M := false
    else
      shown m := true
}

action hearCreate (m : msg) {
  require coming m
  coming m := false
  news R m := decide (stage R ≠ free)
  place m
}

action hearDelete (m : msg) {
  require leaving m ∧ ¬ coming m
  leaving m := false
  gone m := true
  again m := false
  news R m := false
  shown m := false; above m := false; below m := false
}

-- the answer to a send, which may come before the news of it
action hearAnswer (m : msg) {
  require sending m
  sending m := false
  if coming m then
    place m
}

-- READY after the session was lost: what was on the way never comes, and every window is thrown away
action newSession {
  coming M := false; leaving M := false; sending M := false
  shown M := false; above M := false; below M := false
  ready := false; moreAbove := true; moreBelow := false; messy := false
  again M := false
  news R M := false
  old R := oldPagesDropped
}

/-! ## Pages -/

action ask (r : req) (k : Kind) (c : msg) {
  require stage r = free
  stage r := asked; kind r := k; cursor r := c
  news r M := false; old r := false
}

ghost relation wanted (r : req) (m : msg) :=
  (kind r = older → ¬ le (cursor r) m) ∧ (kind r = newer → ¬ le m (cursor r))

-- the server reads a stretch from `lo` to `hi`. The app takes it to have everything on a side where it does not say
-- that there is more: that must be true but for what the app has yet to hear of
action read (r : req) (lo : msg) (hi : msg) (a : Bool) (b : Bool) {
  require stage r = asked
  require a ∨ ∀ x, known x ∧ wanted r x → le lo x
  require b ∨ ∀ x, known x ∧ wanted r x → le x hi
  require (kind r = older → ¬ b) ∧ (kind r = newer → ¬ a)
  stage r := answered
  page r M := decide (server M ∧ wanted r M ∧ le lo M ∧ le M hi)
  pageMoreAbove r := a; pageMoreBelow r := b
}

-- the request failed, or the page is no longer wanted
action giveUp (r : req) {
  require stage r ≠ free
  stage r := free
}

ghost relation got (r : req) (m : msg) := page r m ∧ ¬ (pageKeepsGone ∧ gone m)

action applyWhole (r : req) {
  require stage r = answered ∧ ¬ old r
  require kind r = whole ∨ (¬ pageMustFit ∧ ¬ ready)
  stage r := free
  shown M := decide (got r M)
  above M := false; below M := false
  ready := true; messy := false
  moreAbove := pageMoreAbove r; moreBelow := pageMoreBelow r
  again M := decide ((again M ∨ (pageKeepsNews ∧ news r M)) ∧ ¬ kept M)
}

action applyOlder (r : req) {
  require stage r = answered ∧ ¬ old r ∧ kind r = older ∧ ready
  require ¬ pageMustFit ∨ (shown (cursor r) ∧ ∀ x, shown x → le (cursor r) x)
  stage r := free
  shown M := decide (shown M ∨ got r M)
  above M := false; below M := decide (below M ∧ ¬ got r M)
  moreAbove := pageMoreAbove r
  again M := decide ((again M ∨ (pageKeepsNews ∧ news r M)) ∧ ¬ kept M)
}

action applyNewer (r : req) {
  require stage r = answered ∧ ¬ old r ∧ kind r = newer ∧ ready
  require ¬ pageMustFit ∨ (shown (cursor r) ∧ ∀ x, shown x → le x (cursor r))
  stage r := free
  shown M := decide (shown M ∨ got r M)
  below M := false; above M := decide (above M ∧ ¬ got r M)
  moreBelow := pageMoreBelow r
  again M := decide ((again M ∨ (pageKeepsNews ∧ news r M)) ∧ ¬ kept M)
}

-- follows at once, for each; the theorems do not need that. For any other message that the app was told of it is
-- harmless
action placeAgain (m : msg) {
  require used m ∧ ¬ coming m ∧ ¬ gone m
  again m := false
  place m
}

/-! ## What the app does by itself -/

-- the window is cut at the top: `c` is its new first message, `d` the oldest that the buffer keeps
action trimAbove (c : msg) (d : msg) {
  require ready ∧ shown c
  require ∃ x, shown x ∧ ¬ le c x
  if ∃ x, above x then
    aboveStart := decide (aboveStart ∧ ∀ x, above x ∨ shown x → le d x)
  else
    aboveStart := decide (¬ moreAbove ∧ ∀ x, shown x → le d x)
  above M := decide ((above M ∨ (shown M ∧ ¬ le c M)) ∧ le d M)
  shown M := decide (shown M ∧ le c M)
  moreAbove := true
}

action trimBelow (c : msg) (d : msg) {
  require ready ∧ shown c
  require ∃ x, shown x ∧ ¬ le x c
  if ∃ x, below x then
    belowEnd := decide (belowEnd ∧ ∀ x, below x ∨ shown x → le x d)
  else
    belowEnd := decide (¬ moreBelow ∧ ∀ x, shown x → le x d)
  below M := decide ((below M ∨ (shown M ∧ ¬ le M c)) ∧ le M d)
  shown M := decide (shown M ∧ le M c)
  moreBelow := true
}

-- scrolling into a buffer, down or up to `d`
action drainAbove (d : msg) {
  require ready ∧ (∃ x, shown x) ∧ above d
  moreAbove := decide (¬ aboveStart ∨ ∃ x, above x ∧ ¬ le d x)
  shown M := decide (shown M ∨ (above M ∧ le d M))
  above M := decide (above M ∧ ¬ le d M)
}

action drainBelow (d : msg) {
  require ready ∧ (∃ x, shown x) ∧ below d
  moreBelow := decide (¬ belowEnd ∨ ∃ x, below x ∧ ¬ le x d)
  shown M := decide (shown M ∨ (below M ∧ le M d))
  below M := decide (below M ∧ ¬ le M d)
}

-- "jump to present" when the newest messages are at hand: shows those from `d` on, and keeps those from `e` to `d`
action present (d : msg) (e : msg) {
  require moreBelow ∧ belowEnd ∧ below d
  require ¬ presentChecks ∨ ready
  require (kept e ∧ ¬ le d e) ∨ ∀ x, kept x → le d x
  aboveStart := decide (aboveStart ∧ (∃ x, above x) ∧ ∀ x, kept x → le e x)
  above M := decide ((above M ∨ shown M ∨ (below M ∧ ¬ le d M)) ∧ le e M)
  shown M := decide (below M ∧ le d M)
  below M := false
  moreAbove := decide ((presentChecks ∧ moreAbove) ∨ ∃ x, above x)
  moreBelow := false
  ready := true
}

-- a jump elsewhere, or a change of account: the window waits for a page
action reload {
  ready := false
}

-- the channel is dropped from memory
action forget {
  shown M := false; above M := false; below M := false
  ready := false; moreAbove := true; moreBelow := false; messy := false
}

/-! ## The theorems -/

safety [in_order] ready → ¬ messy
safety [nothing_gone] shown M → ¬ gone M
safety [no_hole] ready ∧ shown A ∧ shown C ∧ le A M ∧ le M C ∧ due M → shown M
safety [end_is_the_end] ready ∧ ¬ moreBelow ∧ shown A ∧ le A M ∧ due M → shown M
safety [start_is_the_start] ready ∧ ¬ moreAbove ∧ shown C ∧ le M C ∧ due M → shown M
safety [empty_is_empty] ready ∧ ¬ moreAbove ∧ ¬ moreBelow ∧ due M → shown M

/-! ## Why they hold -/

-- the server, and what is on its way
invariant [server_used] server M → used M
invariant [coming_used] coming M → used M
invariant [leaving_left] leaving M ∨ gone M → used M ∧ ¬ server M
invariant [gone_heard] gone M → ¬ coming M
invariant [again_heard] again M → used M ∧ ¬ coming M ∧ ¬ gone M
invariant [news_heard] news R M → used M ∧ ¬ coming M ∧ ¬ gone M

-- the window and its buffers are one stretch, in which nothing is missing
invariant [kept_used] kept M → used M ∧ ¬ gone M
invariant [above_first] above A ∧ shown B → ¬ le B A
invariant [below_last] shown A ∧ below B → ¬ le B A
invariant [above_below] above A ∧ below B → ¬ le B A
invariant [kept_whole] ready ∧ kept A ∧ kept C ∧ le A M ∧ le M C ∧ due M → kept M
invariant [to_the_end] ready ∧ ¬ moreBelow ∧ kept A ∧ le A M ∧ due M → kept M
invariant [to_the_start] ready ∧ ¬ moreAbove ∧ kept C ∧ le M C ∧ due M → kept M
invariant [all_of_it] ready ∧ ¬ moreAbove ∧ ¬ moreBelow ∧ due M → kept M
invariant [nothing_below] ready ∧ ¬ moreBelow → ¬ below M
invariant [nothing_above] ready ∧ ¬ moreAbove → ¬ above M
invariant [buffer_to_the_end] ready ∧ belowEnd ∧ below A ∧ le A M ∧ due M → below M
invariant [buffer_to_the_start] ready ∧ aboveStart ∧ above C ∧ le M C ∧ due M → above M

-- a page has what the server had there, and the news has the rest
invariant [page_used] stage R = answered ∧ page R M → used M
invariant [page_wanted] stage R = answered ∧ page R M → wanted R M
invariant [page_whole] stage R = answered ∧ ¬ old R ∧ page R A ∧ page R C ∧ le A M ∧ le M C ∧ known M → page R M ∨ news R M
invariant [page_start] stage R = answered ∧ ¬ old R ∧ ¬ pageMoreAbove R ∧ page R C ∧ le M C ∧ wanted R M ∧ known M → page R M ∨ news R M
invariant [page_end] stage R = answered ∧ ¬ old R ∧ ¬ pageMoreBelow R ∧ page R A ∧ le A M ∧ wanted R M ∧ known M → page R M ∨ news R M
invariant [page_all] stage R = answered ∧ ¬ old R ∧ ¬ pageMoreAbove R ∧ ¬ pageMoreBelow R ∧ wanted R M ∧ known M → page R M ∨ news R M
invariant [one_sided] stage R = answered → (kind R = older → ¬ pageMoreBelow R) ∧ (kind R = newer → ¬ pageMoreAbove R)

#gen_spec

#check_invariants

-- the model as a program, for `Runs.lean`
#gen_executable

end History
