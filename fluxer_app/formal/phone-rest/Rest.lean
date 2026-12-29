/-
SPDX-License-Identifier: AGPL-3.0-or-later
-/
module

public import Veil
public meta import Veil.Frontend.DSL.Infra.EnvExtensions

set_option veil.smt.trust true

/-! # The phone's chat comes to rest

`Phone.lean` says that what is shown is right, as long as nothing is loading and nothing has to be checked. This says
that it gets there: once the network stays up and the reader does no more, all loading ends, a list that was not
checked since a lost connection is checked, and an empty list has asked for messages.

What the messages are does not matter here. What does is who ends what: a load can lose its turn to another one
(`armWindowSwap`), and then each leaves the rest to the other. -/

veil module Rest

type load
instantiate tot : TotalOrder load
open TotalOrder

-- opening: `_switchChannel` reads the database. reload: `refreshMessagesFromNetwork`. jump: `goToRepliedMessage`.
-- toLatest: `jumpToLatestMessages`. probe: `confirmProvisionalTail`
enum Kind = {opening, reload, jump, toLatest, probe}
-- applied: shown, and not marked as checked yet. ending: before `disarmWindowSwap`. closing: after it. tail: the end of
-- `reconcileCurrentChannelFromNetwork`
enum Stage = {free, asked, applied, ending, closing, tail}

/-! ## The rules. The README says where each one is in the app, and what happens without it -/
immutable individual endsLoading : Bool   -- a load that lost its turn ends the loading that it began (tyne#1437)
immutable individual refills : Bool       -- a list that has run empty asks for messages (tyne#1433)
immutable individual keepsLooking : Bool  -- what was not checked is checked as soon as nothing goes on (tyne#1460)
immutable individual leavesIt : Bool      -- a check that lost its turn asks for no other: `look` does (tyne#1459)
immutable individual dropsOld : Bool      -- once a page is shown, the list from an earlier visit is dropped (tyne#1461)
immutable individual keepsNew : Bool      -- what an opening has read from the database does not go over a page

/-! ## The world -/
individual quiet : Bool                   -- from here on the network stays up, and nobody does anything more
individual down : Bool                    -- no connection to the gateway
individual full : Bool                    -- the channel has messages

/-! ## The chat -/
individual inside : Bool                  -- state.channelId
individual loading : Bool                 -- isLoading
individual syncing : Bool                 -- isSyncingMessages
individual failed : Bool                  -- messageLoadFailed: the reader sees a button to try again
individual blank : Bool
individual more : Bool                    -- hasMoreMessages or hasMoreNewerMessages
individual pending : Bool                 -- pendingSessionResync
individual inFlight : Bool                -- _reconcileInFlight
individual timer : Bool                   -- syncRetryTimer
individual scrolling : Bool               -- userScrollActive
individual stale : Bool                   -- messagesNeedResync
individual filled : Bool                  -- ForkRefill._filledChannelId
individual tried : Bool                   -- ForkRefill._goneWhenAsked
individual wrong : Bool                   -- what is shown was not compared with the server since a connection was lost
individual refused : Bool                 -- the last check failed in a way that does not get better by trying again
individual seen : Bool                    -- ForkOwedCheck._shown: what is shown was asked for since a connection was lost
individual held : Bool                    -- _realtimeQueue: all that is shown was deleted, which waits for a load to end
individual asideOld : Bool                -- parkedWindows: the list from an earlier visit is older than that

/-! ## What is on its way -/
function stage : load → Stage
function kind : load → Kind
relation sameWindow : load → Bool         -- _ctx.windowGeneration is what it was
relation sameSwitch : load → Bool         -- _ctx.channelSwitchGeneration is what it was
relation target : load → Bool             -- around a message that the reader wants to see
relation asks : load → Bool               -- resyncRequested
relation fresh : load → Bool              -- no connection was lost since it was asked for
relation hit : load → Bool                -- all messages there were deleted since
relation spins : load → Bool              -- _forkSpinnerToken
relation paged : load → Bool              -- opening: a page was applied since (`windowWrites`)
relation reconciles : load → Bool         -- called by reconcileCurrentChannelFromNetwork
individual armed : Bool
individual swap : load
individual checking : Bool                -- only within a step

#gen_state

ghost relation next (n : load) := stage n = free ∧ ∀ m, stage m = free → le n m
-- no answer comes while something else is between two steps on the phone
ghost relation answers (l : load) := stage l = asked ∧ ∀ m, m ≠ l → stage m = free ∨ stage m = asked
ghost relation current (l : load) := inside ∧ sameWindow l ∧ sameSwitch l
ghost relation owns (l : load) := armed ∧ swap = l

after_init {
  quiet := false; down := false; full := true
  inside := false; loading := false; syncing := false; failed := false; blank := true; more := true
  pending := false; inFlight := false; timer := false; scrolling := false; stale := false
  filled := false; tried := false; wrong := false; refused := false
  seen := false; held := false; asideOld := false
  stage L := free; kind L := reload
  sameWindow L := false; sameSwitch L := false; target L := false; asks L := false; fresh L := false; hit L := false
  spins L := false; reconciles L := false; paged L := false
  armed := false; swap := *; checking := false
}

procedure begin (n : load) (k : Kind) {
  stage n := asked
  kind n := k
  sameWindow n := true
  sameSwitch n := true
  target n := false
  asks n := decide (k = reload ∧ stale)
  fresh n := true
  hit n := false
  reconciles n := false
  paged n := false
  armed := true
  swap := n
}

procedure done (l : load) {
  stage l := free
  kind l := reload
  sameWindow l := false; sameSwitch l := false; target l := false; asks l := false; fresh l := false; hit l := false
  spins l := false; reconciles l := false; paged l := false
}

-- the turn is over, and what the gateway told of meanwhile goes into the list
procedure giveBack {
  armed := false
  if held then
    held := false
    if ¬ blank then
      blank := true
      more := full
      wrong := false
      seen := false
      asideOld := false
}

-- refreshMessagesFromNetwork(showLoadingSpinner: true)
procedure spin (n : load) {
  loading := true
  syncing := false
  failed := false
  begin n reload
  spins L := decide (L = n)
}

-- reconcileCurrentChannelFromNetwork
procedure reconcile (n : load) {
  if inside then
    if loading ∨ syncing ∨ scrolling then
      pending := true
    else
      inFlight := true
      syncing := true
      refused := false
      begin n reload
      reconciles n := true
}

/-! ## The world and the reader, until they are quiet -/

action calm {
  require ¬ quiet ∧ ¬ down
  quiet := true
}

action lose {
  require ¬ quiet ∧ ¬ down
  down := true
  stale := true
  wrong := ¬ blank
  refused := false
  seen := false
  asideOld := true
  fresh L := false
}

-- everything that is shown is deleted, and `rest` says whether the channel has more
action runsEmpty (rest : Bool) {
  require ¬ quiet ∧ full
  full := rest
  hit L := decide (stage L ≠ free)
  tried := false
  if inside ∧ ¬ blank then
    held := true
    if ¬ armed then
      giveBack
}

action enter (n : load) (parked : Bool) {
  require ¬ quiet ∧ ¬ inside ∧ next n
  inside := true
  sameWindow L := false
  sameSwitch L := false
  pending := false; scrolling := false; failed := false; syncing := false; seen := false
  loading := ¬ parked
  blank := ¬ parked
  filled := parked
  tried := false
  more := true
  wrong := decide (parked ∧ (stale ∨ asideOld))
  begin n opening
}

action enterAt (n : load) {
  require ¬ quiet ∧ ¬ inside ∧ next n
  inside := true
  sameWindow L := false
  sameSwitch L := false
  pending := false; scrolling := false; seen := false
  blank := true
  filled := false
  tried := false
  more := true
  wrong := false
  spin n
  target n := true
}

action leave {
  require ¬ quiet ∧ inside
  asideOld := wrong
  inside := false
  sameWindow L := false
  sameSwitch L := false
  scrolling := false; pending := false; armed := false; held := false; timer := false
  loading := false; syncing := false; failed := false; blank := true; more := true; wrong := false; seen := false
  filled := false; tried := false
}

-- the same channel is opened again
action again (n : load) {
  require ¬ quiet ∧ inside ∧ next n
  require ¬ ((loading ∨ syncing) ∧ ¬ blank)
  pending := false
  scrolling := false
  sameSwitch L := false
  if ¬ blank ∧ ¬ failed then
    if stale then
      syncing := true
      refused := false
      begin n reload
  else
    begin n opening
}

-- the same, at a message. `there`: it is in the list
action againAt (n : load) (there : Bool) {
  require ¬ quiet ∧ inside ∧ next n
  pending := false
  scrolling := false
  sameSwitch L := false
  if ¬ (there ∧ ¬ loading ∧ ¬ syncing ∧ ¬ blank) then
    blank := true
    held := false
    wrong := false
    seen := false
    spin n
    target n := true
}

action reloadCurrent (n : load) {
  require ¬ quiet ∧ inside ∧ next n
  refused := false
  spin n
}

action startJump (n : load) {
  require ¬ quiet ∧ inside ∧ next n ∧ ¬ blank
  sameWindow L := false
  sameSwitch L := false
  syncing := true
  begin n jump
}

action startToLatest (n : load) {
  require ¬ quiet ∧ inside ∧ next n ∧ more ∧ ¬ blank ∧ ¬ loading ∧ ∀ l, stage l ≠ free → kind l ≠ toLatest
  sameWindow L := false
  syncing := true
  begin n toLatest
}

action startProbe (n : load) {
  require ¬ quiet ∧ inside ∧ next n ∧ ¬ blank
  begin n probe
}

action startScroll {
  require ¬ quiet ∧ inside ∧ ¬ scrolling
  scrolling := true
}

-- a request fails. `retry`: for want of a connection, or as the server was too busy
action fail (l : load) (retry : Bool) {
  require ¬ quiet ∧ answers l ∧ kind l ≠ opening
  stage l := ending
  if kind l = reload ∧ current l then
    if owns l then
      if retry ∧ ¬ target l then
        timer := true
      else if ¬ target l then
        refused := true
      loading := false
      syncing := false
      failed := blank
    else if asks l ∧ ¬ target l ∧ ¬ leavesIt then
      pending := true
}

/-! ## What goes on by itself -/

action recover (n : load) {
  require down ∧ next n
  down := false
  if timer then
    timer := false
    reconcile n
  if stale then
    if armed ∧ swap = n then
      pending := true
    else
      reconcile n
}

action tick (n : load) {
  require timer ∧ next n
  timer := false
  reconcile n
}

action endScroll (n : load) {
  require scrolling ∧ next n
  scrolling := false
  if pending then
    pending := false
    reconcile n
}

-- the database has answered. `cached`: with messages, and `over`: they are put in the place of what is shown. `will`: they
-- are to be compared with the server's. The load goes on in the place of `l`, whose turn it takes, so that nothing is left
-- to do for `l`
action opened (l : load) (cached : Bool) (over : Bool) (will : Bool) (bare : Bool) {
  require stage l = asked ∧ kind l = opening
  require (stale → will) ∧ (cached → ¬ bare) ∧ (¬ cached → will ∧ ¬ over)
  if inside ∧ sameSwitch l then
    if cached then
      loading := false
      filled := true
      if (blank ∨ over) ∧ ¬ (keepsNew ∧ paged l) then
        blank := decide (hit l)
        held := false
        failed := false
        tried := false
        more := true
        wrong := decide (¬ hit l ∧ (stale ∨ paged l ∨ asideOld))
      syncing := will
      if will then
        refused := false
        begin l reload
      else
        stage l := ending
    else
      blank := true
      held := false
      wrong := false
      seen := false
      if bare then
        loading := false
        syncing := false
        failed := false
        refused := false
        begin l reload
      else
        refused := false
        spin l
  else
    stage l := ending
}

-- the page has come, and all in it is gone (`empty`)
action apply (l : load) (empty : Bool) (goesOn : Bool) {
  require answers l ∧ kind l = reload
  require (empty → ¬ full ∨ hit l) ∧ (empty ∧ full → goesOn)
  if current l ∧ owns l then
    stage l := applied
    armed := false
    held := false
    paged L := decide (stage L = asked ∧ kind L = opening)
    loading := false
    syncing := false
    failed := false
    wrong := ¬ fresh l ∧ ¬ empty
    seen := decide (fresh l ∧ ¬ empty)
    asideOld := decide (asideOld ∧ ¬ dropsOld)
    blank := empty
    more := goesOn
    if ¬ empty then
      filled := true
      tried := false
    else if hit l then
      filled := true
  else
    stage l := ending
    if current l ∧ asks l ∧ ¬ target l ∧ ¬ leavesIt then
      pending := true
}

-- `probes`: the page does not say whether it has the newest message
action mark (l : load) (p : load) (probes : Bool) {
  require stage l = applied
  require (probes → next p) ∧ (¬ probes → p = l)
  stage l := ending
  if current l then
    timer := false
    if ¬ target l ∧ fresh l then
      stale := false
    if probes ∧ ¬ blank then
      begin p probe
}

action applyJump (l : load) (p : load) (found : Bool) (empty : Bool) (probes : Bool) {
  require answers l ∧ kind l = jump
  require (probes → found ∧ next p) ∧ (¬ probes → p = l) ∧ (empty → found ∧ hit l)
  stage l := ending
  if inside ∧ sameSwitch l ∧ owns l ∧ found then
    armed := false
    held := false
    paged L := decide (stage L = asked ∧ kind L = opening)
    loading := false
    blank := empty
    more := true
    wrong := ¬ fresh l ∧ ¬ empty
    seen := decide (seen ∧ ¬ empty)
    filled := true
    if ¬ empty then
      tried := false
    if probes then
      begin p probe
}

action applyToLatest (l : load) (empty : Bool) (goesOn : Bool) {
  require answers l ∧ kind l = toLatest
  require (empty → ¬ full ∨ hit l) ∧ (empty ∧ full → goesOn)
  stage l := ending
  if current l ∧ owns l then
    armed := false
    held := false
    paged L := decide (stage L = asked ∧ kind L = opening)
    blank := empty
    more := goesOn
    wrong := ¬ fresh l ∧ ¬ empty
    seen := decide (seen ∧ ¬ empty)
    if ¬ empty then
      filled := true
      tried := false
    else if hit l then
      filled := true
}

action applyProbe (l : load) {
  require answers l ∧ kind l = probe
  stage l := ending
  if current l ∧ owns l then
    giveBack
}

action disarm (l : load) {
  require stage l = ending
  stage l := closing
  if owns l then
    giveBack
}

-- the rest of `finally`
action finish (l : load) {
  require stage l = closing ∧ kind l = reload ∧ ¬ reconciles l
  if current l then
    loading := decide (loading ∧ ¬ (endsLoading ∧ spins l))
    syncing := false
  checking := decide (pending ∧ ¬ inFlight ∧ inside)
  done l
  if checking then
    pending := false
    checking := false
    if stale then
      reconcile l
}

-- the same within a reconcile, which has an end of its own. With all places taken, a new one takes that of `l`
action finishWithin (l : load) (n : load) {
  require stage l = closing ∧ kind l = reload ∧ reconciles l
  require next n ∨ (n = l ∧ ∀ m, stage m ≠ free)
  if current l then
    loading := decide (loading ∧ ¬ (endsLoading ∧ spins l))
    syncing := false
  checking := decide (pending ∧ ¬ inFlight ∧ inside)
  stage l := tail
  if checking then
    pending := false
    checking := false
    if stale then
      if n = l then
        done l
      reconcile n
}

action finishOther (l : load) {
  require stage l = closing ∧ kind l ≠ reload
  if (kind l = jump ∧ inside ∧ sameSwitch l) ∨ (kind l = toLatest ∧ current l) then
    syncing := false
    loading := decide (loading ∧ kind l ≠ jump)
  done l
}

-- the end of `reconcileCurrentChannelFromNetwork`
action finishReconcile (l : load) {
  require stage l = tail
  inFlight := false
  if current l then
    syncing := false
  done l
  if pending then
    pending := false
    if stale then
      reconcile l
}

action refill (n : load) {
  require refills ∧ next n
  require inside ∧ blank ∧ filled ∧ ¬ tried ∧ more ∧ ¬ loading ∧ ¬ syncing ∧ ¬ failed ∧ ¬ armed
  tried := true
  refused := false
  spin n
}

-- as `refill`: whenever the state has changed or a page no longer holds the list back. `later`: one came to nothing
-- already
action look (n : load) (later : Bool) {
  require keepsLooking ∧ next n
  require inside ∧ stale ∧ ¬ seen ∧ ¬ blank ∧ ¬ loading ∧ ¬ syncing ∧ ¬ failed ∧ ¬ armed ∧
    ¬ scrolling ∧ ¬ timer ∧ ¬ down ∧ ¬ refused
  if later then
    timer := true
  else
    reconcile n
}

/-! ## The theorems -/

ghost relation rest := inside →
  ¬ loading ∧ ¬ syncing ∧ ¬ armed ∧ (¬ wrong ∨ refused) ∧ (¬ blank ∨ ¬ full ∨ failed)

-- nothing goes on any more
ghost relation still := ¬ down ∧ ¬ timer ∧ ¬ scrolling ∧ (∀ l, stage l = free) ∧
  ¬ (refills ∧ inside ∧ blank ∧ filled ∧ ¬ tried ∧ more ∧ ¬ loading ∧ ¬ syncing ∧ ¬ failed ∧ ¬ armed) ∧
  ¬ (keepsLooking ∧ inside ∧ stale ∧ ¬ seen ∧ ¬ blank ∧ ¬ loading ∧ ¬ syncing ∧ ¬ failed ∧ ¬ armed ∧ ¬ refused)

safety [ends_well] still → rest

-- something goes on for as long as something can. After `quiet` nothing else can happen
temporal (only := check) [comes_to_rest]
  (□ ◇ ((
      ⟨tick⟩ ∨ ⟨endScroll⟩ ∨ ⟨opened⟩ ∨ ⟨apply⟩ ∨ ⟨mark⟩ ∨ ⟨applyJump⟩ ∨ ⟨applyToLatest⟩ ∨ ⟨applyProbe⟩ ∨
      ⟨disarm⟩ ∨ ⟨finish⟩ ∨ ⟨finishWithin⟩ ∨ ⟨finishOther⟩ ∨ ⟨finishReconcile⟩ ∨ ⟨refill⟩ ∨ ⟨look⟩) ∨ ¬ (
      Enabled tick ∨ Enabled endScroll ∨ Enabled opened ∨ Enabled apply ∨ Enabled mark ∨ Enabled applyJump ∨
      Enabled applyToLatest ∨ Enabled applyProbe ∨ Enabled disarm ∨ Enabled finish ∨ Enabled finishWithin ∨
      Enabled finishOther ∨ Enabled finishReconcile ∨ Enabled refill ∨ Enabled look)))
  → □ (⌜ quiet ⌝ → ◇ □ ⌜ rest ⌝)

-- the app as it is. The questions in questions.txt switch one of them off
assumption [rules] endsLoading ∧ refills ∧ keepsLooking ∧ leavesIt ∧ dropsOld ∧ keepsNew

/-! ## Why they hold -/

-- the turn is with a load that has not given it back yet
invariant [turn] armed → inside ∧ (stage swap = asked ∨ stage swap = ending)
invariant [places] (stage L = applied ∨ stage L = tail → kind L = reload) ∧ (spins L → kind L = reload ∧ stage L ≠ free)

-- who ends the loading
invariant [ends_the_loading] inside ∧ loading → ∃ l,
  (kind l = opening ∧ stage l = asked ∧ sameSwitch l) ∨
  (spins l ∧ stage l ≠ tail ∧ sameWindow l ∧ sameSwitch l) ∨
  (kind l = jump ∧ stage l ≠ free ∧ sameSwitch l)
invariant [ends_the_syncing] inside ∧ syncing → ∃ l,
  (kind l = opening ∧ stage l = asked ∧ sameSwitch l) ∨
  (kind l = jump ∧ stage l ≠ free ∧ sameSwitch l) ∨
  ((kind l = reload ∨ kind l = toLatest) ∧ stage l ≠ free ∧ sameWindow l ∧ sameSwitch l)

-- a list that shows something
invariant [shown] ¬ blank → inside ∧ filled ∧ ¬ tried ∧ ¬ failed
invariant [held_back] held → armed ∧ ¬ blank
invariant [turn_with_list] armed ∧ stage swap = asked ∧ (kind swap = jump ∨ kind swap = toLatest) → ¬ failed

-- an empty list has asked for messages, or is about to
invariant [gone_since] armed ∧ hit swap → ¬ tried
invariant [fills] inside ∧ blank ∧ full ∧ ¬ failed →
  (filled ∧ ¬ tried ∧ more) ∨ (armed ∧ kind swap = reload ∧ stage swap = asked ∧ sameWindow swap ∧ sameSwitch swap) ∨
  ∃ l, kind l = opening ∧ stage l = asked ∧ sameSwitch l
invariant [fills_after_page] inside ∧ blank ∧ full ∧ ¬ failed ∧
  kind L = opening ∧ stage L = asked ∧ sameSwitch L ∧ paged L →
  (filled ∧ ¬ tried ∧ more) ∨ (armed ∧ kind swap = reload ∧ stage swap = asked ∧ sameWindow swap ∧ sameSwitch swap)

-- what was not checked is known to be so
invariant [unchecked] wrong → stale ∧ ¬ seen ∧ ¬ blank
invariant [seen_shown] seen → ¬ blank
invariant [aside_stale] asideOld → stale
invariant [turn_unfresh] armed ∧ ¬ fresh swap → stale ∧ ¬ seen
invariant [opening_unseen] inside ∧ kind L = opening ∧ stage L = asked ∧ sameSwitch L ∧ ¬ paged L → ¬ seen
invariant [applied_first] stage L = applied ∧ fresh L ∧ armed → fresh swap
invariant [applied_right] stage L = applied ∧ inside ∧ sameWindow L ∧ sameSwitch L ∧ fresh L → ¬ wrong ∧ ¬ asideOld
invariant [applied_seen] stage L = applied ∧ inside ∧ sameWindow L ∧ sameSwitch L ∧ fresh L → seen ∨ blank
invariant [timer_inside] timer → inside
invariant [quiet_up] quiet → ¬ down
invariant [applied_over] stage L = applied ∧ inside ∧ sameWindow L ∧ sameSwitch L ∧
  stage M = asked ∧ kind M = opening ∧ sameSwitch M → paged M

/-! ## Why it gets there

`comes_to_rest` is checked with two loads. From here on it is proved, for any number: once it is quiet, every step makes
something less, and that cannot go on for ever (`Descent.lean`). What gets less is this, where the first that changes
decides:

1. whether the list has to be checked,
2. whether the reader scrolls,
3. how many loads there are whose end can ask for more: all but a check that can still bring the answer, and a probe,
4. whether no check that brings the answer is on its way, though one has to be made,
5. and if so, whether something is in the way of asking for one,
6. how far all loads are from their end (`weight`), with what is still to come after them (`left`). -/

-- a run in Veil never stops, so one that has come to rest needs a step in which nothing happens
action idle {
  pure ()
}

ghost relation isFree (l : load) := stage l = free
ghost relation isQuiet := quiet
ghost relation hasRoom := ∃ n, next n
ghost relation isStale := stale
ghost relation isScrolling := scrolling
ghost relation hard (l : load) :=
  (stage l = asked ∧ (kind l = opening ∨ kind l = jump ∨ kind l = toLatest)) ∨
  (kind l = reload ∧ (stage l = asked ∨ stage l = applied) ∧ (target l ∨ ¬ fresh l))
-- a check whose answer will count
ghost relation good (l : load) := kind l = reload ∧ fresh l ∧ ¬ target l ∧ current l
ghost relation unsure := stale ∧ ¬ ((armed ∧ stage swap = asked ∧ good swap) ∨ ∃ l, stage l = applied ∧ good l)
ghost relation busy := unsure ∧ (loading ∨ syncing ∨ scrolling ∨ armed)
ghost function weight (l : load) : Int :=
  if stage l = asked then (if kind l = probe then 4 else 19) else
  if stage l = applied then 8 else if stage l = ending then 3 else if stage l = closing then 2 else
  if stage l = tail then 1 else 0
-- `d` and `u` stand for `unsure` and `busy`
ghost function left (d : Bool) (u : Bool) : Int :=
  if d then (if u then (if timer then 1 else 0) else (if timer then 0 else 1)) else
    (if timer then 20 else 0) + (if pending then 19 else 0) + (if held then 21 else 0) +
      (if blank then (if tried then 0 else 20) else 10)

-- all that the measure looks at has these values
ghost relation are (w : load → Int) (h : load → Prop) (s : Prop) (m : Prop) (d : Bool) (u : Bool) (g : Int) :=
  (∀ l, weight l = w l) ∧ (∀ l, hard l ↔ h l) ∧ (stale ↔ s) ∧ (scrolling ↔ m) ∧ (unsure ↔ d = true) ∧
  (busy ↔ u = true) ∧ left d u = g
-- enough of the state to see that a step was made
ghost relation looks (sg : load → Stage) (kd : load → Kind) (t : Prop) (c : Prop) :=
  (∀ l, stage l = sg l) ∧ (∀ l, kind l = kd l) ∧ (timer ↔ t) ∧ (scrolling ↔ c)

/-! Each of these is about one step, and the solver answers it. In a goal, `¬ ¬` keeps Veil from taking an "and" apart
too early. -/

temporal (only := verify) [quiet_stays] □ (⌜ quiet ⌝ → ◯ ⌜ quiet ⌝)
temporal (only := verify) [still_stays] □ (⌜ quiet ∧ still ⌝ → ◯ ⌜ ¬ ¬ still ⌝)
temporal (only := verify) [still_rests] □ ⌜ still → rest ⌝

-- only finitely many loads are on their way at any time, as a step takes at most two places
temporal (only := verify) [starts_free] ⌜ ∀ l, stage l = free ⌝
temporal (only := verify) [takes_two]
  ∀ (f : load → Prop), □ (⌜ ∀ l, f l → stage l = free ⌝ → ◯ ⌜ ∃ a b, ∀ l, l ≠ a → l ≠ b → f l → stage l = free ⌝)

-- in quiet, a step leaves all but two as they are, and makes none hard
temporal (only := verify) [changes_two]
  ∀ (w : load → Int),
  □ (⌜ quiet ∧ (∀ l, weight l = w l) ⌝ → ◯ ⌜ ∃ a b, ∀ l, l ≠ a → l ≠ b → weight l = w l ⌝)
temporal (only := verify) [none_gets_hard]
  ∀ (h : load → Prop), □ (⌜ quiet ∧ (∀ l, hard l → h l) ⌝ → ◯ ⌜ ∀ l, hard l → h l ⌝)

temporal (only := verify) [free_is_nothing] □ ⌜ ∀ l, stage l = free → ¬ (weight l ≠ 0 ∨ hard l) ⌝
temporal (only := verify) [weight_counts] □ ⌜ ∀ l, 0 ≤ weight l ⌝
temporal (only := verify) [left_counts] □ ⌜ ∀ (d u : Bool), 0 ≤ left d u ⌝

-- in quiet, every step that does something makes the measure less, whichever two it has changed
temporal (only := verify) [gets_less]
  ∀ (a b : load) (w : load → Int) (h : load → Prop) (s m : Prop) (d u d2 u2 : Bool) (g : Int),
  □ ((⌜ quiet ∧ are w h s m d u g ⌝ ∧ ¬ ⟨idle⟩) →
     ◯ ⌜ (unsure ↔ d2 = true) ∧ (busy ↔ u2 = true) ∧ (∀ l, l ≠ a → l ≠ b → weight l = w l) →
        ((s ∧ ¬ stale) ∨ ((stale → s) ∧
        ((m ∧ ¬ scrolling) ∨ ((scrolling → m) ∧
        ((∃ l, h l ∧ ¬ hard l) ∨
        ((d = true ∧ ¬ d2 = true) ∨ ((d2 = true → d = true) ∧
        ((u = true ∧ ¬ u2 = true) ∨ ((u2 = true → u = true) ∧
          (if a = b then weight a else weight a + weight b) + left d2 u2 <
            (if a = b then w a else w a + w b) + g))))))))) ⌝)
temporal (only := verify) [idle_keeps]
  ∀ (w : load → Int) (h : load → Prop) (s m : Prop) (d u : Bool) (g : Int),
  □ ((⌜ are w h s m d u g ⌝ ∧ ⟨idle⟩) → ◯ ⌜ ¬ ¬ are w h s m d u g ⌝)

-- to do something is not to do nothing
temporal (only := verify) [idle_looks]
  ∀ (sg : load → Stage) (kd : load → Kind) (t c : Prop),
  □ (⌜ looks sg kd t c ⌝ ∧ ⟨idle⟩ → ◯ ⌜ ¬ ¬ looks sg kd t c ⌝)
temporal (only := verify) [steps_look]
  ∀ (sg : load → Stage) (kd : load → Kind) (t c : Prop) (l n : load) (x y z w : Bool),
  □ ((⌜ looks sg kd t c ⌝ ∧ ⟨tick l⟩ → ◯ ⌜ ¬ looks sg kd t c ⌝) ∧
     (⌜ looks sg kd t c ⌝ ∧ ⟨endScroll l⟩ → ◯ ⌜ ¬ looks sg kd t c ⌝) ∧
     (⌜ looks sg kd t c ⌝ ∧ ⟨opened l x y z w⟩ → ◯ ⌜ ¬ looks sg kd t c ⌝) ∧
     (⌜ looks sg kd t c ⌝ ∧ ⟨apply l x y⟩ → ◯ ⌜ ¬ looks sg kd t c ⌝) ∧
     (⌜ looks sg kd t c ⌝ ∧ ⟨mark l n x⟩ → ◯ ⌜ ¬ looks sg kd t c ⌝) ∧
     (⌜ looks sg kd t c ⌝ ∧ ⟨applyJump l n x y z⟩ → ◯ ⌜ ¬ looks sg kd t c ⌝) ∧
     (⌜ looks sg kd t c ⌝ ∧ ⟨applyToLatest l x y⟩ → ◯ ⌜ ¬ looks sg kd t c ⌝) ∧
     (⌜ looks sg kd t c ⌝ ∧ ⟨applyProbe l⟩ → ◯ ⌜ ¬ looks sg kd t c ⌝) ∧
     (⌜ looks sg kd t c ⌝ ∧ ⟨disarm l⟩ → ◯ ⌜ ¬ looks sg kd t c ⌝) ∧
     (⌜ looks sg kd t c ⌝ ∧ ⟨finish l⟩ → ◯ ⌜ ¬ looks sg kd t c ⌝) ∧
     (⌜ looks sg kd t c ⌝ ∧ ⟨finishWithin l n⟩ → ◯ ⌜ ¬ looks sg kd t c ⌝) ∧
     (⌜ looks sg kd t c ⌝ ∧ ⟨finishOther l⟩ → ◯ ⌜ ¬ looks sg kd t c ⌝) ∧
     (⌜ looks sg kd t c ⌝ ∧ ⟨finishReconcile l⟩ → ◯ ⌜ ¬ looks sg kd t c ⌝) ∧
     (⌜ looks sg kd t c ⌝ ∧ ⟨refill l⟩ → ◯ ⌜ ¬ looks sg kd t c ⌝) ∧
     (⌜ looks sg kd t c ⌝ ∧ ⟨look l x⟩ → ◯ ⌜ ¬ looks sg kd t c ⌝))

-- if it is not still, something can go on
temporal (only := verify) [goes_on]
  □ (⌜ quiet ∧ hasRoom ∧ ¬ still ⌝ → ((∃ (n : load), Enabled (tick n)) ∨
    (∃ (n : load), Enabled (endScroll n)) ∨
    (∃ (l : load) (cached over will bare : Bool), Enabled (opened l cached over will bare)) ∨
    (∃ (l : load) (empty more : Bool), Enabled (apply l empty more)) ∨
    (∃ (l p : load) (probes : Bool), Enabled (mark l p probes)) ∨
    (∃ (l p : load) (found empty probes : Bool), Enabled (applyJump l p found empty probes)) ∨
    (∃ (l : load) (empty more : Bool), Enabled (applyToLatest l empty more)) ∨
    (∃ (l : load), Enabled (applyProbe l)) ∨
    (∃ (l : load), Enabled (disarm l)) ∨
    (∃ (l : load), Enabled (finish l)) ∨
    (∃ (l n : load), Enabled (finishWithin l n)) ∨
    (∃ (l : load), Enabled (finishOther l)) ∨
    (∃ (l : load), Enabled (finishReconcile l)) ∨
    (∃ (n : load), Enabled (refill n)) ∨
    (∃ (n : load) (later : Bool), Enabled (look n later))))

-- `comes_to_rest`, for any loads: only that there is always room for one more
temporal (only := verify) [always_comes_to_rest]
  ⌞ ∀ taken : List load, ∃ n, n ∉ taken ∧ ∀ m, m ∉ taken → le n m ⌟ →
  (□ ◇ ((
      ⟨tick⟩ ∨ ⟨endScroll⟩ ∨ ⟨opened⟩ ∨ ⟨apply⟩ ∨ ⟨mark⟩ ∨ ⟨applyJump⟩ ∨ ⟨applyToLatest⟩ ∨ ⟨applyProbe⟩ ∨
      ⟨disarm⟩ ∨ ⟨finish⟩ ∨ ⟨finishWithin⟩ ∨ ⟨finishOther⟩ ∨ ⟨finishReconcile⟩ ∨ ⟨refill⟩ ∨ ⟨look⟩) ∨ ¬ (
      Enabled tick ∨ Enabled endScroll ∨ Enabled opened ∨ Enabled apply ∨ Enabled mark ∨ Enabled applyJump ∨
      Enabled applyToLatest ∨ Enabled applyProbe ∨ Enabled disarm ∨ Enabled finish ∨ Enabled finishWithin ∨
      Enabled finishOther ∨ Enabled finishReconcile ∨ Enabled refill ∨ Enabled look)))
  → □ (⌜ quiet ⌝ → ◇ □ ⌜ rest ⌝)

#gen_spec

#check_invariants

-- Veil forgets a module at the end of its file. This keeps it, for the proofs in Steps.lean and Settles.lean
open Lean Elab Command Veil in
run_cmd do
  let mod ← getCurrentModule
  let all ← globalEnv.get
  globalEnv.add { all with modules := all.modules.insert mod.name mod }

end Rest
