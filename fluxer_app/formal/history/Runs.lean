/-
SPDX-License-Identifier: AGPL-3.0-or-later
-/
import History

/-! # Recorded runs of the web app

`ForkHistoryRuns.test.ts` writes them down: the steps of the model, then what the window looks like,

    applyOlder 1 | ready moreAbove moreBelow belowEnd | 3 4 5 6 | 2 | 7 8

with its flags, the messages that it shows, and its two buffers. The model must allow every line, starting from what
it was after the line before. What a run cannot say is tried out: whether the app takes a page to be the last one on
either side, what the buffers keep, and whether the window is cut, which the app does on its own.

    run.sh runs [--without rule]... file...

This uses the program that `#gen_executable` makes of the model: the very steps that the theorems are about. The names
that it goes by (`NextAct.extracted`, `transitionsOfLabelsRev`, `instFieldRepresentation`) are Veil's own business and may
change with its version. -/

-- the limits that Veil sets inside a model: finding out that its conditions can be computed takes a while
set_option maxHeartbeats 500000
set_option maxRecDepth 1024
set_option synthInstance.maxSize 4096

open Veil History

namespace Runs

abbrev messageCount := 16
abbrev requestCount := 3
abbrev M := Fin messageCount
abbrev Q := Fin requestCount
abbrev Step := Label M Q Stage_IndT Kind_IndT
abbrev S := State (FieldConcreteType M Q Stage_IndT Kind_IndT)
abbrev Rules := Theory M Q Stage_IndT Kind_IndT

/-- The app as it is. -/
def all : Rules :=
  { pageMustFit := true, pageKeepsNews := true, pageKeepsGone := true, oldPagesDropped := true, placed := true,
    presentChecks := true }

def switchOff (rules : Rules) : String → Except String Rules
  | "pageMustFit" => .ok { rules with pageMustFit := false }
  | "pageKeepsNews" => .ok { rules with pageKeepsNews := false }
  | "pageKeepsGone" => .ok { rules with pageKeepsGone := false }
  | "oldPagesDropped" => .ok { rules with oldPagesDropped := false }
  | "placed" => .ok { rules with placed := false }
  | "presentChecks" => .ok { rules with presentChecks := false }
  | other => .error s!"no such rule: {other}"

/-! ## The model as a program -/

/-- The states that a step leads to; none when the model does not allow it there. -/
def after (rules : Rules) (s : S) (step : Step) : List S :=
  letI : LogSwitch := ⟨false⟩
  let next := NextAct.extracted Rules S M Q Stage_IndT Kind_IndT
  (Veil.Extract.transitionsOfLabelsRev next (fun l _ => l) rules s [step] ⟨[], []⟩).successes.map (·.2)

def start (rules : Rules) : List S :=
  letI : LogSwitch := ⟨false⟩
  (History.enumerableTransitionSystem M Q Stage_IndT Kind_IndT rules).initStates

abbrev the (f : State.Label) := (instFieldRepresentation M Q Stage_IndT Kind_IndT f).get

def messages (on : M → Bool) : List M := (List.finRange messageCount).filter on

/-! ## What was seen -/

structure Seen where
  flags : List String
  shown : List M
  above : List M
  below : List M

def sorted (list : List M) : List M := list.mergeSort (· ≤ ·)

def fits (seen : Seen) (s : S) : Bool :=
  let flag (name : String) (is : Bool) := seen.flags.contains name = is
  messages (the .shown s.shown) = sorted seen.shown
  && messages (the .above s.above) = sorted seen.above
  && messages (the .below s.below) = sorted seen.below
  && flag "ready" (the .ready s.ready) && flag "moreAbove" (the .moreAbove s.moreAbove)
  && flag "moreBelow" (the .moreBelow s.moreBelow)
  && (seen.above.isEmpty || flag "aboveStart" (the .aboveStart s.aboveStart))
  && (seen.below.isEmpty || flag "belowEnd" (the .belowEnd s.belowEnd))
  && (the .messy s.messy || seen.shown.Pairwise (· < ·))

/-- A state as a recording would show it. -/
def told (s : S) : String :=
  let numbers (on : M → Bool) := " ".intercalate ((messages on).map (toString ·.val))
  let flags := [("ready", the .ready s.ready), ("moreAbove", the .moreAbove s.moreAbove),
    ("moreBelow", the .moreBelow s.moreBelow),
    ("aboveStart", the .aboveStart s.aboveStart && (messages (the .above s.above)).length > 0),
    ("belowEnd", the .belowEnd s.belowEnd && (messages (the .below s.below)).length > 0)]
  " | ".intercalate [" ".intercalate ((flags.filter (·.2)).map (·.1)),
    numbers (the .shown s.shown) ++ (if the .messy s.messy then " (not in order)" else ""),
    numbers (the .above s.above), numbers (the .below s.below)]

/-! ## Reading a recording -/

/-- The ways to read one step. -/
def readings (step : String) : Except String (List Step) := do
  let words := (step.splitOn " ").filter (· ≠ "")
  let number (place limit : Nat) : Except String Nat :=
    match (words.getD place "").toNat? with
    | some n => if n < limit then .ok n else .error s!"no such number in '{step}'"
    | none => .error s!"no number in '{step}'"
  let m (place : Nat) : Except String M := (Fin.ofNat messageCount ·) <$> number place messageCount
  let r : Except String Q := (Fin.ofNat requestCount ·) <$> number 1 requestCount
  match words.headD "" with
  | "post" => return [.post (← m 1) (words.getD 2 "" = "true")]
  | "delete" => return [.delete (← m 1)]
  | "hearCreate" => return [.hearCreate (← m 1)]
  | "hearDelete" => return [.hearDelete (← m 1)]
  | "hearAnswer" => return [.hearAnswer (← m 1)]
  | "newSession" => return [.newSession]
  | "ask" =>
    let kind ← match words.getD 2 "" with
      | "whole" => .ok Kind_IndT.whole
      | "older" => .ok .older
      | "newer" => .ok .newer
      | _ => .error s!"no such page in '{step}'"
    return [.ask (← r) kind (← m 3)]
  | "read" =>
    let (r, lo, hi) := (← r, ← m 2, ← m 3)
    return [.read r lo hi true true, .read r lo hi true false, .read r lo hi false true, .read r lo hi false false]
  | "giveUp" => return [.giveUp (← r)]
  | "applyWhole" => return [.applyWhole (← r)]
  | "applyOlder" => return [.applyOlder (← r)]
  | "applyNewer" => return [.applyNewer (← r)]
  | "placeAgain" => return [.placeAgain (← m 1)]
  | "drainAbove" => return [.drainAbove (← m 1)]
  | "drainBelow" => return [.drainBelow (← m 1)]
  | "present" => let d ← m 1; return (List.finRange messageCount).map (.present d ·)
  | "reload" => return [.reload]
  | "forget" => return [.forget]
  | _ => .error s!"no such step: '{step}'"

structure Line where
  steps : List String
  seen : Seen

def Line.read (line : String) : Except String Line := do
  let fields := (line.splitOn "|").map (·.trimAscii.toString)
  let numbers (field : Nat) : Except String (List M) :=
    (((fields.getD field "").splitOn " ").filter (· ≠ "")).mapM fun word =>
      match word.toNat? with
      | some n => if n < messageCount then .ok (Fin.ofNat _ n) else .error s!"no such message: {n}"
      | none => .error s!"not a number: '{word}'"
  if fields.length ≠ 5 then throw s!"not a line of a recording: '{line}'"
  let steps := ((fields.getD 0 "").splitOn ",").map (·.trimAscii.toString) |>.filter (· ≠ "")
  return ⟨steps, (fields.getD 1 "").splitOn " ", ← numbers 2, ← numbers 3, ← numbers 4⟩

/-- The model's states after one line, from those before it: all of them, and those that show what was seen. -/
def follow (rules : Rules) (now : List S) (line : Line) : Except String (List S × List S) := do
  let mut states := now
  for step in line.steps do
    -- what a page came too early for is placed at once, before anything else happens
    unless step.startsWith "placeAgain" do states := states.filter fun s => (messages (the .again s.again)).isEmpty
    let ways ← readings step
    states := states.flatMap fun s => ways.flatMap (after rules s)
  let {shown, above, below, ..} := line.seen
  let oldest (list : List M) := (sorted list).head?
  let newest (list : List M) := (sorted list).getLast?
  let cuts : List Step := match oldest shown, newest shown with
    | some lo, some hi => [.trimAbove lo ((oldest above).getD lo), .trimBelow hi ((newest below).getD hi)]
    | _, _ => []
  let all := states ++ states.flatMap fun s => cuts.flatMap (after rules s)
  return (all, all.filter (fits line.seen))

/-! ## The verdict -/

structure Refused where
  run : String
  /-- The lines up to the one that the model has no way past. -/
  lines : List String
  /-- What the model shows there. -/
  instead : List String

structure Verdict where
  runs : Nat := 0
  lines : Nat := 0
  refused : List Refused := []
  steps : Std.TreeMap String Nat := {}

def judge (rules : Rules) (recording : String) : Except String Verdict := do
  let mut verdict : Verdict := {}
  let mut run := ""
  let mut before : List String := []
  let mut now : List S := []
  let mut isRefused := false
  for text in recording.splitOn "\n" do
    if text.isEmpty || text.startsWith "#" then continue
    if text.startsWith "run " then
      (run, before, now, isRefused) := (text, [], start rules, false)
      verdict := {verdict with runs := verdict.runs + 1}
    else if !isRefused then
      let line ← Line.read text
      let (states, fitting) ← follow rules now line
      before := text :: before
      now := fitting
      let steps := line.steps.foldl (init := verdict.steps) fun steps step =>
        steps.alter ((step.splitOn " ").headD "") fun count => some (count.getD 0 + 1)
      verdict := {verdict with lines := verdict.lines + 1, steps}
      if fitting.isEmpty then
        isRefused := true
        let refused := ⟨run, before.reverse, (states.map told).eraseDups⟩
        verdict := {verdict with refused := refused :: verdict.refused}
  if verdict.runs = 0 then throw "no run in it"
  return verdict

def report (verdict : Verdict) : List String :=
  let count := verdict.refused.length
  let word := if count = 0 then "pass" else if count = verdict.runs then "refused" else "some-refused"
  let shortest := (verdict.refused.mergeSort (·.lines.length ≤ ·.lines.length)).take 3
  let steps := verdict.steps.toList.map fun (name, count) => s!"{name} {count}"
  s!"{word}: {verdict.runs} runs, {verdict.lines} lines, {count} refused"
  :: ("steps: " ++ ", ".intercalate steps)
  :: shortest.flatMap fun ⟨run, lines, instead⟩ =>
    let numbered := lines.zipIdx.map fun (line, index) => s!"    {index + 1}  {line}"
    let shows := if instead.isEmpty then ["       ^ the model does not allow this step here"]
      else "       ^ the model has no way past this line. It would show" :: (instead.take 4).map ("         " ++ ·)
    ["", run] ++ numbered ++ shows

end Runs

/-- `[--without rule]... file`: ends with 0 when the file could be judged, whatever the verdict. -/
def main (arguments : List String) : IO UInt32 := do
  let rec read (rules : Runs.Rules) : List String → Except String (Runs.Rules × String)
    | "--without" :: rule :: rest => do read (← Runs.switchOff rules rule) rest
    | [file] => .ok (rules, file)
    | _ => .error "Runs.lean [--without rule]... file"
  let judged ← ExceptT.run do
    let (rules, file) ← ExceptT.mk (pure (read Runs.all arguments))
    ExceptT.mk (return Runs.judge rules (← IO.FS.readFile file))
  match judged with
  | .ok verdict => (Runs.report verdict).forM IO.println; return 0
  | .error problem => IO.eprintln problem; return 3
