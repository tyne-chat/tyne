/-
SPDX-License-Identifier: AGPL-3.0-or-later
-/
module

public import Veil

-- The solver is believed. `veil.sh kernel` switches this off, and Lean checks the solver's proofs too.
set_option veil.smt.trust true

/-! # The history that the phone app shows (tyne-chat/tyne#1425)

One channel on one phone. Unlike the web app, the phone keeps messages in a database (`row`), and notes for which
stretches of the channel it has them all (`known`). What is on the screen (`shown`) comes from there, from pages, and
from the gateway's news. A window that the reader leaves is put away and brought back. -/

veil module Phone

type msg
type req
instantiate tot : TotalOrder msg
open TotalOrder

enum Place = {away, front, aside}                -- the channel is closed, on the screen, or put away
enum Stage = {free, asked, answered, stored}     -- `stored`: the database has the page, the window not yet
enum Kind = {latest, around, check, older, newer}

/-! ## The rules that keep the history right. Without them, the model is the app as it was -/
immutable individual placed : Bool        -- news goes to its place, if the window reaches there
immutable individual placedAside : Bool   -- the same for a window that is put away
immutable individual joinsNews : Bool     -- news that belongs to a page goes into the window with it
immutable individual sparesNews : Bool    -- a page does not take what the phone was told of out of the database
immutable individual dropsGone : Bool     -- what the phone knows to be deleted is neither shown nor stored
immutable individual clearsAll : Bool     -- a page clears the database up to the message that it was asked from
immutable individual ownSession : Bool    -- while online, only what this session has seen counts as known
immutable individual dropsOld : Bool      -- what was asked or heard in an earlier session does not mix with this one's
immutable individual writesFirst : Bool   -- what the phone has heard is written before the database is read
immutable individual lastAtOnce : Bool    -- the channel's last message counts at once, not when it is written
immutable individual liftsBan : Bool      -- news of a message, or a new session, ends its ban from the database
immutable individual seesStart : Bool     -- a reload of the window sees that there is something above it
immutable individual refills : Bool       -- a list that runs empty though the channel is not asks for a page
immutable individual backKnown : Bool     -- the last message id goes back only over a stretch that is known

/-! ## The server -/
relation used : msg → Bool
relation server : msg → Bool
relation coming : msg → Bool              -- its MESSAGE_CREATE is on the way
relation leaving : msg → Bool             -- its MESSAGE_DELETE is on the way

/-! ## The database -/
relation row : msg → Bool
relation known : msg → Bool               -- no message is missing here: message_segments, and ForkSessionHistory
relation banned : msg → Bool              -- MessageDao._recentlyDeleted: is not written, for two minutes
relation unwritten : msg → Bool           -- MessageWriteBatcher: heard, and not written yet
individual hasLast : Bool
individual last : msg                     -- the channel's last message id, as far as the phone knows

/-! ## News that the chat has not looked at yet: it waits while a page is to replace the window -/
relation queued : msg → Bool
relation queuedGone : msg → Bool
relation sooner : msg → msg → Bool        -- of two that wait, the first came first, and is looked at first
relation heard : msg → Bool               -- the phone was told of it in this session, and not that it is deleted
relation gone : msg → Bool                -- the phone was told that it is deleted
relation hadPrev : msg → Bool
function prev : msg → msg                 -- the channel's last message when the news came

/-! ## The window -/
individual place : Place
relation shown : msg → Bool
individual moreAbove : Bool               -- hasMoreMessages
individual moreBelow : Bool               -- hasMoreNewerMessages
individual messy : Bool                   -- what is shown is not in order
individual owed : Bool                    -- a page has to be asked for: at once, or when the reader taps "retry"
individual stale : Bool                   -- messagesNeedResync: a session was lost, and the window not checked since

/-! ## Requests for pages -/
function stage : req → Stage
function kind : req → Kind
function cursor : req → msg
relation window : req → msg → Bool        -- what was shown when a reload of the window was asked for
relation page : req → msg → Bool
relation pageMoreAbove : req → Bool       -- the page's answer; until then, whether the window had more above
relation rowBefore : req → msg → Bool     -- not newer than the newest row when the page was asked for
relation fit : req → Bool                 -- the window has not been replaced since
relation old : req → Bool                 -- asked for in an earlier session
individual armed : Bool                   -- a page is to replace the window, and news waits for it
individual swap : req

#gen_state

-- the app as it is. `run.sh questions` takes this line out, and one of the rules
assumption [rules] placed ∧ placedAside ∧ joinsNews ∧ sparesNews ∧ dropsGone ∧ clearsAll ∧ ownSession ∧ dropsOld ∧ writesFirst ∧ lastAtOnce ∧ liftsBan ∧ seesStart ∧ refills ∧ backKnown

-- the last message that the phone knows of is the newest that is shown
ghost relation atLast := hasLast ∧ shown last ∧ ∀ x, shown x → le x last
-- the phone has been told of it, or never will be
ghost relation told (m : msg) := server m ∧ ¬ coming m
ghost relation blank := ∀ x, ¬ shown x
ghost relation newest (m : msg) := shown m ∧ ∀ x, shown x → le x m
ghost relation oldest (m : msg) := shown m ∧ ∀ x, shown x → le m x
ghost relation written := writesFirst → ∀ x, ¬ unwritten x
-- no message is missing in the database from a to b
ghost relation stretch (a : msg) (b : msg) := ∀ x, le a x ∧ le x b → known x
-- the channel had a message between the end of the window and this one when its news came
ghost relation skips (m : msg) :=
  hadPrev m ∧ ¬ gone (prev m) ∧ ¬ le m (prev m) ∧ (∃ x, shown x) ∧ ∀ x, shown x → ¬ le (prev m) x

ghost relation wanted (r : req) (m : msg) :=
  (kind r = older → ¬ le (cursor r) m) ∧ (kind r = newer → ¬ le m (cursor r))
-- what a page brings to the window
ghost relation brings (r : req) (m : msg) := page r m ∧ ¬ (dropsGone ∧ gone m)
-- between its first and its last message
ghost relation inside (r : req) (m : msg) := (∃ x, page r x ∧ le x m) ∧ ∃ y, page r y ∧ le m y
-- the stretch that it says everything about, which goes on to the message that it was asked from
ghost relation covers (r : req) (m : msg) :=
  (∃ x, page r x) ∧ ((∃ x, page r x ∧ le x m) ∨ (kind r = newer ∧ ¬ le m (cursor r))) ∧
  ((∃ y, page r y ∧ le m y) ∨ (kind r = older ∧ ¬ le (cursor r) m))
-- the latest page ends before it, though it was the newest row, or below it
ghost relation overhangs (r : req) (m : msg) :=
  kind r = latest ∧ rowBefore r m ∧ (∃ x, page r x) ∧ ∀ x, page r x → ¬ le m x
-- a page has these as good as the server's: its own, and what the phone was told of and belongs there. That goes beyond
-- its first and last message where the page says that there is nothing
ghost relation joined (r : req) (m : msg) := page r m ∨ (sparesNews ∧ heard m ∧ wanted r m ∧
  (kind r = newer ∨ ((kind r = older ∨ kind r = latest) ∧ ¬ pageMoreAbove r) ∨ ∃ y, page r y ∧ le y m) ∧
  (kind r = older ∨ kind r = latest ∨ ∃ y, page r y ∧ le m y))
-- the rows that a page takes out of the database: between those, and up to the message that it was asked from
ghost relation drops (r : req) (m : msg) :=
  row m ∧ ¬ page r m ∧ ¬ (sparesNews ∧ heard m) ∧ (overhangs r m ∨ (∃ x, joined r x) ∧
    ((∃ x, joined r x ∧ le x m) ∨ (clearsAll ∧ kind r = newer ∧ ¬ le m (cursor r))) ∧
    ((∃ y, joined r y ∧ le m y) ∨ (clearsAll ∧ kind r = older ∧ ¬ le (cursor r) m)))
-- what a reload of the window leaves: what the page has of it, and what was added since it was asked for
ghost relation kept (r : req) (m : msg) :=
  (brings r m ∧ (∃ x, shown x ∧ le x m) ∧ ∃ y, shown y ∧ le m y) ∨ (shown m ∧ ¬ window r m ∧ ¬ inside r m)

after_init {
  used M := false; server M := false; coming M := false; leaving M := false
  row M := false; known M := false; banned M := false; unwritten M := false; hasLast := false
  queued M := false; queuedGone M := false; sooner M N := false; heard M := false; gone M := false; hadPrev M := false
  place := away; shown M := false; owed := false
  moreAbove := true; moreBelow := false; messy := false; stale := false
  stage R := free; kind R := latest; page R M := false; pageMoreAbove R := false; window R M := false
  rowBefore R M := false; fit R := false; old R := false
  armed := false
}

/-! ## The server -/

action post (m : msg) {
  require ¬ used m
  used m := true
  server m := true
  coming m := true
}

action delete (m : msg) {
  require server m
  server m := false
  leaving m := true
}

/-! ## What the phone hears -/

-- the chat looks at it later (`look`), and the database has it later still (`write`)
action hearCreate (m : msg) {
  require coming m
  coming m := false
  sooner X m := queued X
  sooner m X := false
  queued m := decide (place ≠ away)
  hadPrev m := hasLast
  prev m := last
  heard m := true
  unwritten m := true
  if liftsBan then
    banned m := false
  if ownSession then
    known X := decide (known X ∨ (hasLast ∧ (∃ n, known n ∧ le last n) ∧ (∀ x, known x → ¬ le m x) ∧
      le X m ∧ ∀ x, known x → le x X))
  if lastAtOnce then
    if ¬ hasLast ∨ ¬ le m last then
      last := m
    hasLast := true
}

action write (m : msg) {
  require unwritten m
  unwritten m := false
  if ¬ banned m then
    row m := true
  if ¬ ownSession then
    known X := decide (known X ∨ (hadPrev m ∧ (∃ n, known n ∧ le (prev m) n) ∧ (∀ x, known x → ¬ le m x) ∧
      le X m ∧ ∀ x, known x → le x X))
  if ¬ lastAtOnce then
    if ¬ hasLast ∨ ¬ le m last then
      last := m
    hasLast := true
}

-- the last id goes back to the newest message that the phone has, or stays
action hearDelete (m : msg) (back : Bool) (p : msg) {
  require leaving m ∧ ¬ coming m
  require back → hasLast ∧ last = m ∧ p ≠ m ∧ (row p ∨ (lastAtOnce ∧ unwritten p)) ∧
    ∀ x, (row x ∨ (lastAtOnce ∧ unwritten x)) ∧ x ≠ m → le x p
  require back ∧ backKnown → stretch p m
  leaving m := false
  row m := false
  unwritten m := false
  banned m := true
  gone m := true
  queuedGone m := decide (place ≠ away)
  heard m := false
  if back then
    last := p
}

-- two minutes later
action expire {
  banned M := false
}

-- RealtimeSync._nextMessagesForSync, and ParkedWindows.appendCreatedToParkedWindow
action look (m : msg) {
  require queued m ∧ ¬ armed ∧ ∀ x, queued x → ¬ sooner x m
  queued m := false
  if ¬ shown m ∧ ¬ gone m then
    if (place = front ∧ placed) ∨ (place = aside ∧ placedAside) then
      if blank then
        if ¬ moreBelow ∧ (¬ moreAbove ∨ ¬ hadPrev m ∨ le (prev m) m) then
          shown m := true
        else
          owed := decide (owed ∨ refills)
      else if (∀ x, shown x → le x m) ∧ (moreBelow ∨ skips m) then
        moreBelow := true
      else if ¬ ((∀ x, shown x → le m x) ∧ moreAbove) then
        shown m := true
    else if place = front ∧ ¬ moreBelow then
      if skips m then
        moreBelow := true
      else
        messy := decide (messy ∨ ∃ x, shown x ∧ ¬ le x m)
        shown m := true
    else if place = aside ∧ ¬ moreBelow ∧ ∀ x, shown x → ¬ le m x then
      shown m := true
}

action lookGone (m : msg) {
  require queuedGone m ∧ ¬ queued m ∧ ¬ armed
  queuedGone m := false
  owed := decide (owed ∨ (refills ∧ shown m ∧ (∀ x, shown x → x = m) ∧ (moreAbove ∨ moreBelow)))
  shown m := false
  if place = aside ∧ blank then
    place := away
    queued M := false
    queuedGone M := false
}

-- READY: what was on the way never comes, and the server says what its last message is, even if that is deleted
action newSession (p : msg) (some : Bool) (forgets : Bool) {
  require some → used p ∧ ∀ x, used x → le x p
  require ¬ some → ∀ x, ¬ used x
  coming M := false
  leaving M := false
  hasLast := some
  last := p
  stale := true
  heard M := false
  old R := decide (stage R ≠ free)
  if writesFirst then
    row M := decide (row M ∨ (unwritten M ∧ ¬ banned M))
    unwritten M := false
  if ownSession then
    known M := false
  if liftsBan then
    banned M := false
  if dropsOld then
    queued M := false
  if forgets then
    gone M := false
}

/-! ## Pages -/

action ask (r : req) (k : Kind) (c : msg) {
  require place = front ∧ stage r = free
  require k = older → moreAbove ∧ oldest c
  require k = newer → moreBelow ∧ newest c
  require k = check → ¬ blank
  owed := false
  stage r := asked
  kind r := k
  cursor r := c
  window r M := decide (k = check ∧ shown M)
  fit r := true
  old r := false
  pageMoreAbove r := moreAbove
  rowBefore r M := decide (∃ x, row x ∧ le M x)
  if k = latest ∨ k = around ∨ k = check then
    armed := true
    swap := r
}

-- something else than the window asks for the latest page, and only the database gets it
action peek (r : req) {
  require stage r = free
  stage r := asked
  kind r := latest
  window r M := false
  fit r := false
  old r := false
  rowBefore r M := decide (∃ x, row x ∧ le M x)
}

-- the server puts it together: from lo to hi, and `a` says whether there is more above
action read (r : req) (lo : msg) (hi : msg) (a : Bool) {
  require stage r = asked
  require a ∨ ∀ x, told x ∧ wanted r x → le lo x
  require a → ∃ x, server x ∧ wanted r x ∧ le lo x ∧ le x hi
  require kind r = older ∨ kind r = latest → ∀ x, told x ∧ wanted r x → le x hi
  require kind r = newer → ∀ x, told x ∧ wanted r x → le lo x
  require kind r = newer → (∃ x, told x ∧ wanted r x) → ∃ x, server x ∧ wanted r x ∧ le lo x ∧ le x hi
  require kind r = around → (∃ x, told x) → ∃ x, server x ∧ le lo x ∧ le x hi
  -- a reload reaches beyond the window on both sides, if there is something, and unless the app knows already that
  -- there is something above, or knew it when it asked
  require kind r = check → ∀ x, window r x → le lo x ∧ le x hi
  require kind r = check ∧ ¬ moreAbove ∧ ¬ pageMoreAbove r → (∃ x, told x ∧ ∀ y, window r y → ¬ le y x) →
    ∃ x, server x ∧ le lo x ∧ ∀ y, window r y → ¬ le y x
  stage r := answered
  page r M := decide (server M ∧ wanted r M ∧ le lo M ∧ le M hi)
  pageMoreAbove r := a
}

-- the answer comes: MessageRepository._fetchMessagePage writes it to the database
action store (r : req) {
  require stage r = answered
  stage r := stored
  if ¬ (dropsOld ∧ old r) then
    banned M := decide (banned M ∨ drops r M)
    row M := decide ((row M ∧ ¬ drops r M) ∨ (brings r M ∧ ¬ banned M))
    known M := decide (known M ∨ covers r M)
}

-- The latest page tells which message is the channel's last one, when the phone knew of none, or had kept the id only
-- because something might be missing below it. It does not go below the page's own newest, which may be deleted since.
-- Or there is none: nothing is on the page, and the phone has nothing
action lowerLast (r : req) (p : msg) (some : Bool) {
  require stage r = stored ∧ kind r = latest ∧ ¬ old r
  require some → (∃ x, page r x) ∧ (row p ∨ unwritten p ∨ page r p)
  require some → ∀ x, row x ∨ unwritten x ∨ page r x → le x p
  require ¬ some → ∀ x, ¬ row x ∧ ¬ unwritten x ∧ ¬ page r x
  hasLast := some
  last := p
}

action giveUp (r : req) (unsure : Bool) {
  require stage r ≠ free
  stage r := free
  moreBelow := decide (moreBelow ∨ unsure)
  if armed ∧ swap = r then
    armed := false
    owed := true
}

procedure settle (r : req) {
  stage r := free
  armed := false
  fit R := false
  if ¬ old r then
    stale := false
}

-- `unsure`: the app says that there is more below, and asks for the newest page to see (`confirm`). If that is empty, it
-- may ask once more, and says until then that there is more above
action applyWhole (r : req) (unsure : Bool) {
  require place = front ∧ armed ∧ swap = r ∧ stage r = stored ∧ (kind r = latest ∨ kind r = around)
  settle r
  shown M := decide (brings r M)
  messy := false
  moreAbove := decide (pageMoreAbove r ∨ ((unsure ∨ kind r = around) ∧ ∀ x, ¬ page r x))
  moreBelow := decide ((∃ x, page r x) ∧ (unsure ∨ (kind r = around ∧ ∀ x, page r x → ¬ (hasLast ∧ le last x))))
  owed := decide (refills ∧ (kind r = latest ∨ ∃ x, page r x) ∧ (∀ x, ¬ brings r x) ∧ (moreAbove ∨ moreBelow))
}

-- a reload of what is shown: neither adds nor removes anything outside
action applyCheck (r : req) (unsure : Bool) {
  require place = front ∧ armed ∧ swap = r ∧ stage r = stored ∧ kind r = check
  settle r
  moreBelow := decide (unsure ∨ ¬ (hasLast ∧ kept r last ∧ ∀ x, kept r x → le x last))
  moreAbove := decide (moreAbove ∨ (seesStart ∧ ∃ x, page r x ∧ ∀ y, shown y → ¬ le y x))
  owed := decide (refills ∧ ∀ x, ¬ kept r x)
  shown M := decide (kept r M)
  messy := false
}

-- nothing comes after the window: the newest page ends with the same message
action confirm (r : req) (m : msg) {
  require place = front ∧ armed ∧ swap = r ∧ stage r = stored ∧ kind r = latest
  require newest m ∧ page r m ∧ ∀ x, page r x → le x m
  stage r := free
  armed := false
  moreBelow := false
}

-- `early`: news of deletions that waits for another page is looked at with this one
action applyOlder (r : req) (early : Bool) {
  require place = front ∧ stage r = stored ∧ kind r = older ∧ fit r ∧ oldest (cursor r) ∧ ¬ (dropsOld ∧ old r)
  stage r := free
  moreAbove := pageMoreAbove r
  shown M := decide ((shown M ∧ ¬ (early ∧ queuedGone M)) ∨ brings r M ∨
    (joinsNews ∧ heard M ∧ wanted r M ∧ (¬ pageMoreAbove r ∨ ∃ x, page r x ∧ le x M)))
  owed := decide (owed ∨ (refills ∧ blank ∧ (moreAbove ∨ moreBelow)))
}

-- `nothing`: the server has nothing newer, and no news of it came since. (The app looks at the newest page too, unless it
-- did so before)
action applyNewer (r : req) (early : Bool) (nothing : Bool) {
  require place = front ∧ stage r = stored ∧ kind r = newer ∧ fit r ∧ newest (cursor r) ∧ ¬ (dropsOld ∧ old r)
  require nothing → (∀ x, ¬ page r x) ∧ ∀ x, heard x → le x (cursor r)
  stage r := free
  shown M := decide ((shown M ∧ ¬ (early ∧ queuedGone M)) ∨ brings r M ∨
    (joinsNews ∧ heard M ∧ wanted r M ∧ ∃ y, page r y ∧ le M y))
  moreBelow := decide (¬ atLast ∧ ¬ nothing)
  owed := decide (owed ∨ (refills ∧ blank ∧ (moreAbove ∨ moreBelow)))
}

/-! ## From the database -/

-- a stale window is checked at once, so it may be anything. While one is checked, nothing else fills it. `early` is as
-- with the server's pages
action openStored (lo : msg) {
  require place = front ∧ blank ∧ written ∧ ¬ (armed ∧ kind swap = check)
  require row lo ∧ hasLast ∧ row last ∧ (∀ x, row x → le x last) ∧ (stale ∨ stretch lo last)
  shown M := decide (row M ∧ le lo M)
  moreAbove := true
  moreBelow := false
  messy := false
  owed := false
}

action olderStored (lo : msg) (c : msg) (early : Bool) {
  require place = front ∧ ¬ stale ∧ moreAbove ∧ oldest c ∧ written
  require row lo ∧ ¬ le c lo ∧ stretch lo c
  shown M := decide ((shown M ∧ ¬ (early ∧ queuedGone M)) ∨ (row M ∧ le lo M ∧ le M c))
}

action newerStored (hi : msg) (c : msg) (early : Bool) {
  require place = front ∧ ¬ stale ∧ moreBelow ∧ newest c ∧ written
  require row hi ∧ ¬ le hi c ∧ stretch c hi
  shown M := decide ((shown M ∧ ¬ (early ∧ queuedGone M)) ∨ (row M ∧ le c M ∧ le M hi))
  moreBelow := decide (¬ (hasLast ∧ hi = last))
}

/-! ## The reader -/

-- a page is asked for at once, and the news waits for it. Until it comes, or if it fails, `openStored`
action enter (r : req) (k : Kind) {
  require place = away ∧ stage r = free ∧ (k = latest ∨ k = around)
  stage r := asked
  kind r := k
  window r M := false
  fit r := true
  old r := false
  rowBefore r M := decide (∃ x, row x ∧ le M x)
  armed := true
  swap := r
  owed := false
  place := front
  shown M := false
  moreAbove := true
  moreBelow := false
  messy := false
}

action leave {
  require place = front
  armed := false
  fit R := false
  if ∃ x, shown x then
    place := aside
  else
    place := away
    queued M := false
    queuedGone M := false
}

-- a window that is put away is not kept for ever
action forget {
  require place = aside
  place := away
  shown M := false
  queued M := false
  queuedGone M := false
}

action comeBack (anew : Bool) {
  require place = aside
  require anew → stale ∧ ¬ moreBelow
  place := front
  owed := false
  if anew then
    shown M := false
    moreAbove := true
    messy := false
}

action trimAbove (c : msg) {
  require place = front ∧ ¬ moreBelow ∧ shown c ∧ ∃ x, shown x ∧ ¬ le c x
  shown M := decide (shown M ∧ le c M)
  moreAbove := true
}

action trimBelow (c : msg) {
  require place = front ∧ shown c ∧ ∃ x, shown x ∧ ¬ le x c
  shown M := decide (shown M ∧ le M c)
  moreBelow := true
}

/-! ## The theorems -/

-- what the phone should have, if its window reaches there
ghost relation due (m : msg) := told m ∧ ¬ queued m
ghost relation sure := place ≠ away ∧ ¬ stale

safety [in_order] ¬ messy
safety [nothing_gone] sure ∧ shown M → server M ∨ leaving M ∨ queuedGone M
safety [no_hole] sure ∧ shown A ∧ shown C ∧ le A M ∧ le M C ∧ due M → shown M
safety [end_is_the_end] sure ∧ ¬ moreBelow ∧ shown A ∧ le A M ∧ due M → shown M
safety [start_is_the_start] sure ∧ ¬ moreAbove ∧ shown C ∧ le M C ∧ due M → shown M
-- the app greets the reader with the start of the channel when it shows nothing and waits for nothing
safety [blank_is_empty] sure ∧ place = front ∧ blank ∧ due M → armed ∨ owed
safety [empty_is_empty] sure ∧ ¬ moreAbove ∧ ¬ moreBelow ∧ due M → shown M
-- where the database says that it has everything, it has, and nothing else
safety [known_whole] known M ∧ told M → row M ∨ unwritten M
safety [known_true] known M ∧ row M → server M ∨ leaving M

/-! ## Why they hold -/

-- the server, and what is on its way
invariant [server_used] server M → used M
invariant [coming_there] coming M → used M ∧ (server M ∨ leaving M)
invariant [leaving_left] leaving M → used M ∧ ¬ server M
invariant [gone_left] gone M → used M ∧ ¬ server M ∧ ¬ coming M ∧ ¬ row M ∧ ¬ unwritten M
invariant [queued_there] queued M → used M ∧ ¬ coming M ∧ (server M ∨ leaving M ∨ gone M)
invariant [queued_gone] queuedGone M → used M ∧ ¬ server M ∧ ¬ coming M
-- what is newer than a message that was the newest when its news came, came after it
invariant [queue_order] queued M ∧ (¬ hadPrev M ∨ le (prev M) M) ∧ told N ∧ ¬ le N M → queued N ∧ sooner M N

-- the database
invariant [last_is_last] told M → hasLast ∧ le M last
invariant [row_used] row M → used M
invariant [row_last] row M ∨ unwritten M → known M ∨ (hasLast ∧ le M last)
invariant [unwritten_there] unwritten M → used M ∧ ¬ coming M ∧ (server M ∨ leaving M)
invariant [ban_right] banned M → ¬ told M

-- what the phone was told of in this session
invariant [heard_there] heard M → used M ∧ ¬ coming M ∧ (server M ∨ leaving M)
invariant [heard_kept] heard M ∧ told M → row M ∨ unwritten M
invariant [heard_queued] queued M → heard M ∨ gone M

-- a page of this session has what the server had there, and the phone was told of the rest. News of a page that is to
-- replace the window waits for it
ghost relation later (r : req) (m : msg) := heard m ∧ (armed ∧ swap = r → queued m)
ghost relation fresh (r : req) := (stage r = answered ∨ stage r = stored) ∧ ¬ old r
invariant [page_there] fresh R ∧ page R M → used M ∧ (server M ∨ leaving M ∨ gone M)
invariant [page_wanted] fresh R ∧ page R M → wanted R M
invariant [page_whole] fresh R ∧ page R A ∧ page R C ∧ le A M ∧ le M C ∧ told M → page R M ∨ later R M
invariant [page_start] fresh R ∧ ¬ pageMoreAbove R ∧ page R C ∧ le M C ∧ wanted R M ∧ told M → page R M ∨ later R M
invariant [page_end] fresh R ∧ (kind R = older ∨ kind R = latest) ∧ page R A ∧ le A M ∧ wanted R M ∧ told M → page R M ∨ later R M
invariant [page_newer] fresh R ∧ kind R = newer ∧ page R C ∧ le M C ∧ wanted R M ∧ told M → page R M ∨ later R M
invariant [page_all] fresh R ∧ ¬ pageMoreAbove R ∧ (kind R = older ∨ kind R = latest) ∧ wanted R M ∧ told M → page R M ∨ later R M
invariant [page_full] fresh R ∧ pageMoreAbove R → ∃ x, page R x
invariant [page_nothing] fresh R ∧ kind R = newer ∧ (∀ x, ¬ page R x) ∧ wanted R M ∧ told M → later R M
invariant [page_around] fresh R ∧ kind R = around ∧ (∀ x, ¬ page R x) ∧ told M → later R M
invariant [page_check] fresh R ∧ kind R = check ∧ window R A ∧ window R C ∧ le A M ∧ le M C ∧ told M → page R M ∨ later R M
-- or the app knew already that there is more above, and has perhaps got it since
invariant [page_beyond] fresh R ∧ kind R = check ∧ told M ∧ (∀ y, window R y → ¬ le y M) →
  later R M ∨ (∃ x, page R x ∧ ∀ y, window R y → ¬ le y x) ∨
  (armed ∧ swap = R → moreAbove ∨ shown M ∨ ∀ y, shown y → ¬ le M y)

invariant [page_kept] fresh R ∧ stage R = stored ∧ page R M ∧ told M → row M ∨ unwritten M

-- the window, and the page that is to replace it
invariant [window_there] stage R ≠ free ∧ kind R = check → ∃ w, window R w
invariant [old_stale] fit R ∧ old R → stale
invariant [swap_right] armed → place = front ∧ fit swap ∧ stage swap ≠ free ∧ kind swap ≠ older ∧ kind swap ≠ newer
invariant [away_empty] place = away → ¬ shown M ∧ ¬ queued M ∧ ¬ queuedGone M
invariant [aside_full] place = aside → ∃ x, shown x

-- what a page has added to the window while a reload of it is on its way is right, even if the rest is not
ghost relation checked := armed ∧ kind swap = check ∧ ¬ old swap
invariant [added_there] checked ∧ shown M ∧ ¬ window swap M → server M ∨ leaving M ∨ queuedGone M
invariant [added_whole] checked ∧ shown A ∧ shown C ∧ le A M ∧ le M C ∧ due M →
  shown M ∨ ((∃ w, window swap w ∧ le w M) ∧ ∃ w, window swap w ∧ le M w)
invariant [added_start] checked ∧ ¬ moreAbove ∧ shown C ∧ le M C ∧ due M →
  shown M ∨ (∃ w, window swap w ∧ le w M) ∨ ∀ y, shown y → ∃ w, window swap w ∧ le w y

-- an older page of this session came since, and was the channel's first
invariant [added_first] checked ∧ stage swap = asked ∧ pageMoreAbove swap ∧ ¬ moreAbove ∧ shown C ∧ le M C ∧ due M ∧
  (∀ w, window swap w → ¬ le w M) → shown M
invariant [added_below] checked ∧ ¬ moreAbove ∧ shown C ∧ le M C ∧ due M ∧ (∀ w, window swap w → ¬ le M w) → shown M

-- Veil looks for a proof that the invariants are decidable, which takes Lean longer than it may by default. Without it,
-- the solver is given goals that it cannot read ("cannot translate Type")
set_option synthInstance.maxHeartbeats 1000000
#gen_spec
set_option synthInstance.maxHeartbeats 20000

#check_invariants

-- the model as a program, for `Runs.lean`
#gen_executable

end Phone
