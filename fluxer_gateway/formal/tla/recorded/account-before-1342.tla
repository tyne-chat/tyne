---- MODULE Traces ----
\* expect: refused
\* From a build without tyne#1342's fix: an event right behind the presence's move is lost.
\* Written by formal/trace/gw_accounts.erl for AccountTrace.tla.
EXTENDS Integers
TracedEvents == {"e1"}
TracedSessions == {"s1"}
TracedPresences == 3
Traces == <<
[join |-> FALSE, old |-> {"s1"}, got |-> [e1 |-> 0], lines |-> <<
  [n |-> "A", o |-> "table", own |-> "A", u |-> 1, v |-> 1, w |-> {}],
  [n |-> "B", o |-> "table", own |-> "A", u |-> 2, v |-> 1, w |-> {}],
  [n |-> "B", o |-> "table", own |-> "B", u |-> 3, v |-> 2, w |-> {}],
  [n |-> "A", o |-> "table", own |-> "B", u |-> 4, v |-> 2, w |-> {}],
  [o |-> "arrives", p |-> 1, s |-> "s1", u |-> 5, w |-> {}],
  [o |-> "leaves", s |-> "s1", u |-> 6, w |-> {}],
  [k |-> "repoint", o |-> "takes", p |-> 1, s |-> "s1", u |-> 7, w |-> {}],
  [k |-> "rebound", kept |-> TRUE, o |-> "hears", on |-> "s1", r |-> "O", u |-> 8, w |-> {}],
  [o |-> "moves", p |-> 1, u |-> 9, w |-> {}],
  [e |-> "e1", n |-> "B", o |-> "asked", u |-> 10, w |-> {}],
  [k |-> "done", kept |-> TRUE, o |-> "relayed", s |-> "s1", u |-> 11, w |-> {}],
  [o |-> "handed", p |-> 2, u |-> 12, w |-> {}],
  [o |-> "moved", p |-> 1, to |-> 2, u |-> 13, w |-> {}],
  [o |-> "ends", p |-> 1, u |-> 14, w |-> {}],
  [e |-> "e1", o |-> "found", ps |-> {1}, u |-> 15, w |-> {}],
  [k |-> "moved", o |-> "hears", on |-> "s1", r |-> "N", u |-> 16, w |-> {}],
  [k |-> "connect", o |-> "takes", p |-> 2, r |-> "N", s |-> "s1", u |-> 17, w |-> {}],
  [o |-> "answer", p |-> 2, r |-> "N", s |-> "s1", u |-> 18, w |-> {}],
  [o |-> "goes", s |-> "s1", u |-> 19, w |-> {}]>>]>>
====
