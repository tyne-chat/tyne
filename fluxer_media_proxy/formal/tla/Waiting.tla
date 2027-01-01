------------------------------- MODULE Waiting -------------------------------
\* SPDX-License-Identifier: AGPL-3.0-or-later
\*
\* Fork: how the media proxy's jobs wait (tyne-chat/tyne#1502). A job has its file looked at, which needs one of a few
\* places. If the file has a lot of metadata it gives the place back and waits for the one long look. Then it knows how
\* much memory it needs, waits in line for that, and runs. If it turns out to need more, it takes more if there is some,
\* or ends, gives everything back and waits again for the larger amount. Its request can go away at any moment.
\*
\* In the code: src/server/native_task_executor/fork_admission.rs. Whose turn it is in the line (fork_line.rs) is simpler
\* here, first come first served, because a test runs the real rules through every order already.
\*
\* A step is what happens under one lock, or between two points where others can come in between. So a request can go
\* away after its place was given to it and before it has noticed.
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS
  Jobs,
  Long,       \* those with a lot of metadata
  Places,     \* as many files are looked at at once
  Memory,     \* one job can have all of it, and nobody more
  MostRaises, \* after this many refusals a job asks for everything
  Leaves,     \* whether requests go away before they have their answer
  Slips       \* mistakes that are switched on

VARIABLES
  at,         \* [Jobs -> where it is]
  there,      \* [Jobs -> whether the request still waits for the answer]
  needs,      \* [Jobs -> the memory it needs in the end], more than Memory if nothing is enough
  asks,       \* [Jobs -> the memory it asks for, or has]
  raises,     \* [Jobs -> how often it was refused more]
  keeps,      \* [Jobs -> the memory it has while it waits for more], which should be nothing
  places, turn, used,           \* what is free, free, and in use
  forPlace, forTurn, forMemory  \* who waits, in order

vars == <<at, there, needs, asks, raises, keeps, places, turn, used, forPlace, forTurn, forMemory>>

\* Work goes on in a thread of its own, also when nobody waits for the result any more.
Working == {"looks", "looks long", "runs"}

Init ==
  /\ at = [j \in Jobs |-> "new"]
  /\ there = [j \in Jobs |-> TRUE]
  /\ needs \in [Jobs -> 1..Memory + 1]
  /\ asks \in [Jobs -> 1..Memory]
  /\ \A j \in Jobs : asks[j] <= needs[j]
  /\ raises = [j \in Jobs |-> 0] /\ keeps = [j \in Jobs |-> 0]
  /\ places = Places /\ turn = 1 /\ used = 0
  /\ forPlace = <<>> /\ forTurn = <<>> /\ forMemory = <<>>

Goes(j, where) == at' = [at EXCEPT ![j] = where]
Without(queue, j) == SelectSeq(queue, LAMBDA k : k /= j)

\* Mistake: a job that waits for its long look keeps the place.
KeepsPlace(j) == "keeps place" \in Slips /\ j \in Long

Ask(j) ==
  /\ at[j] = "new"
  /\ Goes(j, "for place") /\ forPlace' = Append(forPlace, j)
  /\ UNCHANGED <<there, needs, asks, raises, keeps, places, turn, used, forTurn, forMemory>>

GivePlace ==
  /\ forPlace /= <<>> /\ places > 0
  /\ Goes(Head(forPlace), "has place") /\ forPlace' = Tail(forPlace) /\ places' = places - 1
  /\ UNCHANGED <<there, needs, asks, raises, keeps, turn, used, forTurn, forMemory>>

Look(j) ==
  /\ at[j] = "has place" /\ Goes(j, "looks")
  /\ UNCHANGED <<there, needs, asks, raises, keeps, places, turn, used, forPlace, forTurn, forMemory>>

\* The look is over, and the place is free before the request hears of it.
Looked(j) ==
  /\ at[j] = "looks"
  /\ places' = IF KeepsPlace(j) /\ there[j] THEN places ELSE places + 1
  /\ Goes(j, IF ~there[j] THEN "over" ELSE IF j \in Long THEN "wants turn" ELSE "wants memory")
  /\ UNCHANGED <<there, needs, asks, raises, keeps, turn, used, forPlace, forTurn, forMemory>>

AskTurn(j) ==
  /\ at[j] = "wants turn"
  /\ Goes(j, "for turn") /\ forTurn' = Append(forTurn, j)
  /\ UNCHANGED <<there, needs, asks, raises, keeps, places, turn, used, forPlace, forMemory>>

GiveTurn ==
  /\ forTurn /= <<>> /\ turn = 1
  /\ Goes(Head(forTurn), "has turn") /\ forTurn' = Tail(forTurn) /\ turn' = 0
  /\ UNCHANGED <<there, needs, asks, raises, keeps, places, used, forPlace, forMemory>>

\* Mistake: the long look needs a place too, and waits for it with the turn in its hand.
LookLong(j) ==
  /\ at[j] = "has turn" /\ Goes(j, "looks long")
  /\ IF "place again" \in Slips THEN places > 0 /\ places' = places - 1 ELSE places' = places
  /\ UNCHANGED <<there, needs, asks, raises, keeps, turn, used, forPlace, forTurn, forMemory>>

LookedLong(j) ==
  /\ at[j] = "looks long" /\ turn' = 1
  /\ places' = places + (IF KeepsPlace(j) THEN 1 ELSE 0) + (IF "place again" \in Slips THEN 1 ELSE 0)
  /\ Goes(j, IF there[j] THEN "wants memory" ELSE "over")
  /\ UNCHANGED <<there, needs, asks, raises, keeps, used, forPlace, forTurn, forMemory>>

\* What no job can have is refused at once.
AskMemory(j) ==
  /\ at[j] = "wants memory"
  /\ IF asks[j] > Memory
       THEN Goes(j, "over") /\ forMemory' = forMemory
       ELSE Goes(j, "for memory") /\ forMemory' = Append(forMemory, j)
  /\ IF asks[j] > Memory THEN used' = used - keeps[j] /\ keeps' = [keeps EXCEPT ![j] = 0] ELSE UNCHANGED <<used, keeps>>
  /\ UNCHANGED <<there, needs, asks, raises, places, turn, forPlace, forTurn>>

GiveMemory ==
  /\ forMemory /= <<>>
  /\ LET j == Head(forMemory) IN
       /\ used + asks[j] - keeps[j] <= Memory
       /\ Goes(j, "has memory") /\ used' = used + asks[j] - keeps[j] /\ keeps' = [keeps EXCEPT ![j] = 0]
  /\ forMemory' = Tail(forMemory)
  /\ UNCHANGED <<there, needs, asks, raises, places, turn, forPlace, forTurn>>

Run(j) ==
  /\ at[j] = "has memory" /\ Goes(j, "runs")
  /\ UNCHANGED <<there, needs, asks, raises, keeps, places, turn, used, forPlace, forTurn, forMemory>>

\* It needs more, at some point up to all that it needs in the end, and there is room.
Grow(j) == \E more \in asks[j] + 1..needs[j] :
  /\ at[j] = "runs" /\ used + more - asks[j] <= Memory
  /\ asks' = [asks EXCEPT ![j] = more] /\ used' = used + more - asks[j]
  /\ UNCHANGED <<at, there, needs, raises, keeps, places, turn, forPlace, forTurn, forMemory>>

\* There is no room: it ends, and asks for what it would have needed. Mistake: it waits for that with what it has.
Refuse(j) == \E more \in asks[j] + 1..needs[j] :
  /\ at[j] = "runs" /\ used + more - asks[j] > Memory
  /\ IF "keeps memory" \in Slips /\ there[j]
       THEN keeps' = [keeps EXCEPT ![j] = asks[j]] /\ used' = used
       ELSE keeps' = keeps /\ used' = used - asks[j]
  /\ raises' = [raises EXCEPT ![j] = @ + 1]
  /\ asks' = [asks EXCEPT ![j] = IF raises'[j] < MostRaises \/ more > Memory THEN more ELSE Memory]
  /\ Goes(j, IF there[j] THEN "wants memory" ELSE "over")
  /\ UNCHANGED <<there, needs, places, turn, forPlace, forTurn, forMemory>>

Finish(j) ==
  /\ at[j] = "runs" /\ asks[j] >= needs[j]
  /\ Goes(j, "over") /\ used' = used - asks[j]
  /\ UNCHANGED <<there, needs, asks, raises, keeps, places, turn, forPlace, forTurn, forMemory>>

\* The request's deadline passes, or its client is gone. What waits leaves the line, what was given goes back, and work
\* goes on to its end.
Leave(j) ==
  /\ Leaves /\ there[j] /\ at[j] \notin {"new", "over"}
  /\ there' = [there EXCEPT ![j] = FALSE]
  /\ at' = IF at[j] \in Working THEN at ELSE [at EXCEPT ![j] = "over"]
  /\ forPlace' = Without(forPlace, j) /\ forTurn' = Without(forTurn, j) /\ forMemory' = Without(forMemory, j)
  /\ places' = IF at[j] = "has place" \/ (KeepsPlace(j) /\ at[j] \in {"wants turn", "for turn", "has turn"})
                 THEN places + 1 ELSE places
  /\ turn' = IF at[j] = "has turn" THEN 1 ELSE turn
  /\ used' = CASE at[j] = "has memory" /\ "forgets" \notin Slips -> used - asks[j]
               [] at[j] \in {"wants memory", "for memory"} -> used - keeps[j]
               [] OTHER -> used
  /\ keeps' = [keeps EXCEPT ![j] = 0]
  /\ UNCHANGED <<needs, asks, raises>>

Over == (\A j \in Jobs : at[j] = "over") /\ UNCHANGED vars

Step(j) == Ask(j) \/ Look(j) \/ Looked(j) \/ AskTurn(j) \/ LookLong(j) \/ LookedLong(j) \/ AskMemory(j) \/ Run(j)
             \/ Grow(j) \/ Refuse(j) \/ Finish(j)
Give == GivePlace \/ GiveTurn \/ GiveMemory
Next == Give \/ (\E j \in Jobs : Step(j) \/ Leave(j)) \/ Over

\* Work ends, and nothing that can go on is forgotten. Nobody has to leave.
Spec == Init /\ [][Next]_vars /\ WF_vars(Give) /\ \A j \in Jobs : WF_vars(Step(j))

-----------------------------------------------------------------------------
\* What should hold

RECURSIVE Sum(_)
Sum(some) == IF some = {} THEN 0 ELSE LET j == CHOOSE j \in some : TRUE IN asks[j] + Sum(some \ {j})
In(where) == {j \in Jobs : at[j] \in where}

\* Everything that was given is with a job that can go on, or free. So nothing is lost or given back twice, whenever a
\* request goes away.
NothingLost ==
  /\ places = Places - Cardinality(In({"has place", "looks"}))
  /\ turn = 1 - Cardinality(In({"has turn", "looks long"}))
  /\ used = Sum(In({"has memory", "runs"}))

Within == places \in 0..Places /\ turn \in 0..1 /\ used \in 0..Memory

\* Whoever waits does so for somebody who works, and never for somebody who waits too.
WaitsForWork ==
  /\ (forPlace /= <<>> /\ places = 0) => Cardinality(In({"has place", "looks"})) = Places
  /\ (forTurn /= <<>> /\ turn = 0) => In({"has turn", "looks long"}) /= {}
  /\ (forMemory /= <<>> /\ used + asks[Head(forMemory)] > Memory) => used = Sum(In({"has memory", "runs"}))

\* In the end every request has its answer, without any having to leave, and everything is free again.
EndsWell == <>(\A j \in Jobs : at[j] = "over")
EndsFree == (\A j \in Jobs : at[j] = "over") => places = Places /\ turn = 1 /\ used = 0
=============================================================================
