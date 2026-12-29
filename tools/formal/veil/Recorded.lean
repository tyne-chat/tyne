/-
SPDX-License-Identifier: AGPL-3.0-or-later
-/
import Std

/-! # Does a model allow a recorded run?

What the `Runs.lean` of every model shares (README.md, "Recorded runs"). A recording has runs, `run <name>`, and below
that their lines: `steps | what was seen | ...`. A line is read by the model's own `Runs.lean`. The model must have a way
through every line, starting from what it was after the line before. -/

namespace Recorded

/-- One model, with its rules as they are asked for. -/
structure Checker (State : Type) where
  start : List State
  /-- The states after a line, from those before it: all of them, and those that show what was seen. -/
  follow : List State → String → Except String (List State × List State)
  /-- What a recording would show of a state. -/
  told : State → String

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

/-- The steps of a line. -/
def stepsOf (line : String) : List String :=
  ((line.takeWhile (· ≠ '|')).toString.splitOn ",").map (·.trimAscii.toString) |>.filter (· ≠ "")

def judge {State : Type} (checker : Checker State) (recording : String) : Except String Verdict := do
  let mut verdict : Verdict := {}
  let mut run := ""
  let mut before : List String := []
  let mut now : List State := []
  let mut isRefused := false
  for text in recording.splitOn "\n" do
    if text.isEmpty || text.startsWith "#" then continue
    if text.startsWith "run " then
      (run, before, now, isRefused) := (text, [], checker.start, false)
      verdict := {verdict with runs := verdict.runs + 1}
    else if !isRefused then
      let (states, fitting) ← checker.follow now text
      before := text :: before
      now := fitting
      let steps := (stepsOf text).foldl (init := verdict.steps) fun steps step =>
        steps.alter ((step.splitOn " ").headD "") fun count => some (count.getD 0 + 1)
      verdict := {verdict with lines := verdict.lines + 1, steps}
      if fitting.isEmpty then
        isRefused := true
        let refused := ⟨run, before.reverse, (states.map checker.told).eraseDups⟩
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

/-- `[--without rule]... file`: ends with 0 when the file could be judged, whatever the verdict. -/
def main {Rules State : Type} (all : Rules) (switchOff : Rules → String → Option Rules)
    (checker : Rules → Checker State) (arguments : List String) : IO UInt32 := do
  let rec read (rules : Rules) : List String → Except String (Rules × String)
    | "--without" :: rule :: rest => match switchOff rules rule with
      | some rules => read rules rest
      | none => .error s!"no such rule: {rule}"
    | [file] => .ok (rules, file)
    | _ => .error "Runs.lean [--without rule]... file"
  let judged ← ExceptT.run do
    let (rules, file) ← ExceptT.mk (pure (read all arguments))
    ExceptT.mk (return judge (checker rules) (← IO.FS.readFile file))
  match judged with
  | .ok verdict => (report verdict).forM IO.println; return 0
  | .error problem => IO.eprintln problem; return 3

end Recorded
