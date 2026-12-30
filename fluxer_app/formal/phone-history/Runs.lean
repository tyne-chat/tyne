/-
SPDX-License-Identifier: AGPL-3.0-or-later
-/
import Phone
import Recorded

/-! # Recorded runs of the phone app

tyne-mobile's `chat_view_model_history_runs_fork_test.dart` writes them down: what happened, what the app says of the
window, and the messages that it shows,

    hearCreate 7, store 0 | open moreAbove | 3 4 5 7

The steps are those of the model that can be seen from outside: what the server and the reader do, what the phone hears,
who asks for a page, when the server reads it (`read`) and when the database has it (`store`). What the app does on its
own is tried out: what becomes of a page or of news, and what it takes from the database (`byItself`).

    run.sh runs [--without rule]... file...

This uses the program that `#gen_executable` makes of the model: the very steps that the theorems are about. The names
that it goes by (`NextAct.extracted`, `transitionsOfLabelsRev`, `instFieldRepresentation`) are Veil's own business and may
change with its version. -/

-- the limits that Veil sets inside a model: finding out that its conditions can be computed takes a while
set_option maxHeartbeats 500000
set_option maxRecDepth 1024
set_option synthInstance.maxSize 4096

open Veil Phone

namespace Runs

abbrev messageCount := 24
/-- The last one is never in a recording: `openings` needs it. -/
abbrev requestCount := 5
abbrev M := Fin messageCount
abbrev Q := Fin requestCount
abbrev Step := Label M Q Place_IndT Stage_IndT Kind_IndT
abbrev S := State (FieldConcreteType M Q Place_IndT Stage_IndT Kind_IndT)
abbrev Rules := Theory M Q Place_IndT Stage_IndT Kind_IndT

/-- The app as it is. -/
def all : Rules :=
  { placed := true, placedAside := true, joinsNews := true, sparesNews := true, dropsGone := true, clearsAll := true,
    ownSession := true, dropsOld := true, writesFirst := true, lastAtOnce := true, liftsBan := true, seesStart := true,
    refills := true, backKnown := true }

def switchOff (rules : Rules) : String → Option Rules
  | "placed" => some { rules with placed := false }
  | "placedAside" => some { rules with placedAside := false }
  | "joinsNews" => some { rules with joinsNews := false }
  | "sparesNews" => some { rules with sparesNews := false }
  | "dropsGone" => some { rules with dropsGone := false }
  | "clearsAll" => some { rules with clearsAll := false }
  | "ownSession" => some { rules with ownSession := false }
  | "dropsOld" => some { rules with dropsOld := false }
  | "writesFirst" => some { rules with writesFirst := false }
  | "lastAtOnce" => some { rules with lastAtOnce := false }
  | "liftsBan" => some { rules with liftsBan := false }
  | "seesStart" => some { rules with seesStart := false }
  | "refills" => some { rules with refills := false }
  | "backKnown" => some { rules with backKnown := false }
  | _ => none

/-! ## The model as a program -/

/-- The states that a step leads to; none when the model does not allow it there. -/
def after (rules : Rules) (s : S) (step : Step) : List S :=
  letI : LogSwitch := ⟨false⟩
  let next := NextAct.extracted Rules S M Q Place_IndT Stage_IndT Kind_IndT
  (Veil.Extract.transitionsOfLabelsRev next (fun l _ => l) rules s [step] ⟨[], []⟩).successes.map (·.2)

def start (rules : Rules) : List S :=
  letI : LogSwitch := ⟨false⟩
  (Phone.enumerableTransitionSystem M Q Place_IndT Stage_IndT Kind_IndT rules).initStates

abbrev the (f : State.Label) := (instFieldRepresentation M Q Place_IndT Stage_IndT Kind_IndT f).get

def messages (on : M → Bool) : List M := (List.finRange messageCount).filter on

def shown (s : S) : List M := messages (the .shown s.shown)

/-! ## A line -/

structure Line where
  steps : List String
  flags : List String
  shown : List M

def Line.read (line : String) : Except String Line := do
  let [_, flags, shown] := (line.splitOn "|").map (·.trimAscii.toString) | throw s!"not a line of a recording: '{line}'"
  let numbers ← ((shown.splitOn " ").filter (· ≠ "")).mapM fun word =>
    match word.toNat? with
    | some n => if n < messageCount then .ok (Fin.ofNat _ n) else .error s!"no such message: {n}"
    | none => .error s!"not a number: '{word}'"
  return ⟨Recorded.stepsOf line, flags.splitOn " ", numbers⟩

def fits (seen : Line) (s : S) : Bool :=
  let says (name : String) := seen.flags.contains name
  if says "closed" then the .place s.place ≠ .front
  else the .place s.place = .front
    && shown s = seen.shown.mergeSort (· ≤ ·)
    && says "moreAbove" = the .moreAbove s.moreAbove && says "moreBelow" = the .moreBelow s.moreBelow
    && (the .messy s.messy || seen.shown.Pairwise (· < ·))
    -- the app checks a window more often than it must
    && (says "stale" || !the .stale s.stale)

/-- A state as a recording would show it. -/
def told (s : S) : String :=
  if the .place s.place ≠ .front then "closed" else
  let flags := [("stale", the .stale s.stale), ("moreAbove", the .moreAbove s.moreAbove),
    ("moreBelow", the .moreBelow s.moreBelow)]
  " | ".intercalate [" ".intercalate ("open" :: (flags.filter (·.2)).map (·.1)),
    " ".intercalate ((shown s).map (toString ·.val)) ++ (if the .messy s.messy then " (not in order)" else "")]

/-! ## What the recorded steps mean -/

/-- Shows nothing yet, or the window that was put away; a page is asked for at once, later, or not at all. -/
def openings (after : S → Step → List S) (s : S) : List S :=
  let closed := s :: after s .forget
  closed ++ after s (.comeBack false) ++ after s (.comeBack true) ++
    closed.flatMap fun s => (after s (.enter (Fin.last _) .latest)).flatMap (after · (.giveUp (Fin.last _) false))

/-- The states after one recorded step. -/
def take (after : S → Step → List S) (step : String) (s : S) : Except String (List S) := do
  let words := (step.splitOn " ").filter (· ≠ "")
  let number (place limit : Nat) : Except String Nat :=
    match (words.getD place "").toNat? with
    | some n => if n < limit then .ok n else .error s!"no such number in '{step}'"
    | none => .error s!"no number in '{step}'"
  let m (place : Nat) : Except String M := (Fin.ofNat messageCount ·) <$> number place messageCount
  let r : Except String Q := (Fin.ofNat requestCount ·) <$> number 1 (requestCount - 1)
  let away := s :: after s .forget
  match words.headD "" with
  | "post" => return after s (.post (← m 1))
  | "delete" => return after s (.delete (← m 1))
  -- with the message that the app takes for the channel's last one before it, if the recording says that
  | "hearCreate" =>
    let news ← m 1
    let next := after s (.hearCreate news)
    match words[2]? with
    | none => return next
    | some "none" => return next.filter (!the .hadPrev ·.hadPrev news)
    | some _ => let last ← m 2; return next.filter fun s => the .hadPrev s.hadPrev news && the .prev s.prev news = last
  | "hearDelete" =>
    let m ← m 1
    return after s (.hearDelete m false 0) ++ (List.finRange messageCount).flatMap (after s <| .hearDelete m true ·)
  -- all that waits is written at once
  | "write" =>
    return (messages (the .unwritten s.unwritten)).foldl (fun states m => states.flatMap (after · (.write m))) [s]
  | "newSession" =>
    let (last, isThere) ← if words.length = 1 then pure (0, false) else do pure (← m 1, true)
    return [true, false].flatMap fun forgets => after s (.newSession last isThere forgets)
  | "ask" =>
    let r ← r
    match words.getD 2 "" with
    | "latest" => return after s (.ask r .latest 0) ++ away.flatMap (after · (.enter r .latest))
    | "around" => return after s (.ask r .around 0) ++ away.flatMap (after · (.enter r .around))
    | "check" => return after s (.ask r .check 0)
    | "older" => return after s (.ask r .older (← m 3))
    | "newer" => return after s (.ask r .newer (← m 3))
    | _ => .error s!"no such page in '{step}'"
  | "peek" => return after s (.peek (← r))
  | "read" =>
    let r ← r
    let (lo, hi) ← if words.length = 2 then pure (0, 0) else do pure (← m 2, ← m 3)
    return [true, false].flatMap fun above => after s (.read r lo hi above)
  | "store" => return after s (.store (← r))
  | "fail" => let r ← r; return [false, true].flatMap fun unsure => after s (.giveUp r unsure)
  | "open" => return openings after s
  | "leave" => return (after s .leave).flatMap fun s => s :: after s .forget
  | "reload" => return s :: (after s .leave).flatMap fun s => s :: after s .forget
  | "forget" => return if the .place s.place = .aside then after s .forget else [s]
  | _ => .error s!"no such step: '{step}'"

/-- What the app may do on its own. What it takes from the database, and what it cuts off, ends where the list then
does. -/
def byItself (seen : Line) (s : S) : List Step := Id.run do
  let mut steps : List Step := []
  if !the .armed s.armed then
    steps := (messages (the .queued s.queued)).map (.look ·) ++ (messages (the .queuedGone s.queuedGone)).map (.lookGone ·)
  let ends := shown s
  for r in List.finRange requestCount do
    if the .stage s.stage r = .stored then
      steps := .giveUp r false :: steps ++ match the .kind s.kind r with
        | .older => [.applyOlder r false, .applyOlder r true]
        | .newer => [.applyNewer r false false, .applyNewer r true false, .applyNewer r false true, .applyNewer r true true]
        | .check => [.applyCheck r false, .applyCheck r true]
        | .around => [.applyWhole r false, .applyWhole r true]
        | .latest => .giveUp r true :: .applyWhole r false :: .applyWhole r true :: ends.getLast?.toList.map (.confirm r ·)
          ++ .lowerLast r 0 false :: (List.finRange messageCount).map (.lowerLast r · true)
  if let (some first, some last) := (seen.shown.head?, seen.shown.getLast?) then
    steps := steps ++ match ends.head?, ends.getLast? with
      | some oldest, some newest =>
        (if first < oldest then [.olderStored first oldest false, .olderStored first oldest true] else if oldest < first then [.trimAbove first] else []) ++
        (if newest < last then [.newerStored last newest false, .newerStored last newest true] else if last < newest then [.trimBelow last] else [])
      | _, _ => [.openStored first]
  return steps

/-- All states that `steps` lead to, from `states` on. -/
partial def closure (after : S → Step → List S) (steps : S → List Step) (states : List S) : Std.HashSet S :=
  let rec go (seen : Std.HashSet S) : List S → Std.HashSet S
    | [] => seen
    | s :: rest =>
      let new := ((steps s).flatMap (after s)).filter (!seen.contains ·)
      go (seen.insertMany new) (new ++ rest)
  go (.ofList states) states

/-- Pages and news do not wait when nothing keeps them. In the background (`waits`) the news waits for a frame. -/
def isDone (seen : Line) (s : S) : Bool :=
  (List.finRange requestCount).all (the .stage s.stage · ≠ .stored)
  && (the .armed s.armed || seen.flags.contains "waits"
    || (messages (the .queued s.queued)).isEmpty && (messages (the .queuedGone s.queuedGone)).isEmpty)

def follow (rules : Rules) (now : List S) (text : String) : Except String (List S × List S) := do
  let line ← Line.read text
  let mut states := (closure (after rules) (byItself line) now).toList
  for step in line.steps do
    let next ← states.mapM (take (after rules) step)
    states := (closure (after rules) (byItself line) next.flatten).toList
  let done := states.filter (isDone line)
  return (done, done.filter (fits line))

def checker (rules : Rules) : Recorded.Checker S := { start := start rules, follow := follow rules, told }

end Runs

def main : List String → IO UInt32 := Recorded.main Runs.all Runs.switchOff Runs.checker
