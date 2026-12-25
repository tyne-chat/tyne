---- MODULE Traces ----
\* expect: refused
\* A build without the fix of tyne#1364: person 2 rejoined before the replay and got e5 twice.
\* Written by formal/trace/gw_trace.erl.
EXTENDS Integers
TracedEvents == {"e1","e2","e3","e4","e5","e6"}
TracedPeople == {1,2}
Traces == <<
[p |-> "serving", drain |-> TRUE, people |-> {1,2}, ends |-> [e1 |-> [ok |-> TRUE, got |-> <<1,1>>], e2 |-> [ok |-> TRUE, got |-> <<1,1>>], e3 |-> [ok |-> TRUE, got |-> <<1,1>>], e4 |-> [ok |-> TRUE, got |-> <<1,1>>], e5 |-> [ok |-> TRUE, got |-> <<1,2>>], e6 |-> [ok |-> TRUE, got |-> <<1,1>>]], lines |-> <<
  [e |-> "e1", n |-> "A", o |-> "enter", to |-> "A", u |-> 1, w |-> {}],
  [e |-> "e1", o |-> "ran", ok |-> TRUE, u |-> 2, w |-> {}],
  [e |-> "e1", o |-> "P takes", u |-> 3, w |-> {}],
  [e |-> "e1", o |-> "frame", s |-> 1, u |-> 4, w |-> {}],
  [e |-> "e1", o |-> "frame", s |-> 2, u |-> 5, w |-> {}],
  [e |-> "e2", n |-> "B", o |-> "enter", to |-> "A", u |-> 6, w |-> {}],
  [e |-> "e2", o |-> "ran", ok |-> TRUE, u |-> 7, w |-> {}],
  [e |-> "e2", o |-> "P takes", u |-> 8, w |-> {}],
  [e |-> "e2", o |-> "frame", s |-> 2, u |-> 9, w |-> {}],
  [e |-> "e2", o |-> "frame", s |-> 1, u |-> 10, w |-> {}],
  [e |-> "e3", n |-> "B", o |-> "enter", to |-> "A", u |-> 11, w |-> {}],
  [e |-> "e3", o |-> "ran", ok |-> TRUE, u |-> 12, w |-> {}],
  [e |-> "e3", o |-> "P takes", u |-> 13, w |-> {}],
  [e |-> "e3", o |-> "frame", s |-> 2, u |-> 14, w |-> {}],
  [e |-> "e3", o |-> "frame", s |-> 1, u |-> 15, w |-> {}],
  [e |-> "e4", n |-> "A", o |-> "enter", to |-> "A", u |-> 16, w |-> {}],
  [e |-> "e4", o |-> "ran", ok |-> TRUE, u |-> 17, w |-> {}],
  [e |-> "e4", o |-> "P takes", u |-> 18, w |-> {}],
  [e |-> "e4", o |-> "frame", s |-> 1, u |-> 19, w |-> {}],
  [e |-> "e4", o |-> "frame", s |-> 2, u |-> 20, w |-> {}],
  [e |-> "e5", n |-> "B", o |-> "enter", to |-> "A", u |-> 21, w |-> {}],
  [o |-> "A sees B", ok |-> TRUE, u |-> 22, w |-> {}],
  [o |-> "P freeze", u |-> 23, w |-> {}],
  [e |-> "e5", o |-> "ran", ok |-> TRUE, u |-> 24, w |-> {}],
  [e |-> "e5", o |-> "P takes", u |-> 25, w |-> {}],
  [e |-> "e5", o |-> "frame", s |-> 1, u |-> 26, w |-> {}],
  [o |-> "B sees A", ok |-> TRUE, u |-> 27, w |-> {}],
  [is |-> {"arriving"}, o |-> "B start_transferred", u |-> 28, w |-> {}, x |-> FALSE],
  [is |-> {"running"}, o |-> "B started", u |-> 29, w |-> {}, x |-> FALSE],
  [o |-> "P moved", u |-> 30, w |-> {}],
  [e |-> "e5", o |-> "frame", s |-> 2, u |-> 31, w |-> {}],
  [o |-> "Q replay", u |-> 32, w |-> {}],
  [e |-> "e5", o |-> "frame", s |-> 2, u |-> 33, w |-> {}],
  [e |-> "e6", n |-> "B", o |-> "enter", to |-> "B", u |-> 34, w |-> {}],
  [e |-> "e6", o |-> "ran", ok |-> TRUE, u |-> 35, w |-> {}],
  [e |-> "e6", o |-> "Q takes", u |-> 36, w |-> {}],
  [e |-> "e6", o |-> "frame", s |-> 2, u |-> 37, w |-> {}],
  [e |-> "e6", o |-> "frame", s |-> 1, u |-> 38, w |-> {}]>>]>>
====
