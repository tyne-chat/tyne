---- MODULE Traces ----
\* expect: refused
\* From a build without tyne#1380's fix: a client comes back with RESUME while its session connects to a presence,
\* which then takes that session twice.
\* Written by formal/trace/gw_accounts.erl for AccountTrace.tla.
EXTENDS Integers
TracedEvents == {}
TracedSessions == {"s1"}
TracedPresences == 3
Traces == <<
[join |-> FALSE, old |-> {"s1"}, got |-> <<>>, lines |-> <<
  [n |-> "A", o |-> "table", own |-> "A", u |-> 1, v |-> 1, w |-> {}],
  [n |-> "B", o |-> "table", own |-> "A", u |-> 2, v |-> 1, w |-> {}],
  [o |-> "resumes", r |-> "O", s |-> "s1", u |-> 3, w |-> {}],
  [o |-> "resumes", r |-> "O", s |-> "s1", u |-> 4, w |-> {}],
  [o |-> "resumes", r |-> "O", s |-> "s1", u |-> 5, w |-> {}],
  [n |-> "A", o |-> "table", own |-> "B", u |-> 6, v |-> 2, w |-> {}],
  [n |-> "B", o |-> "table", own |-> "B", u |-> 7, v |-> 2, w |-> {}],
  [o |-> "resumes", r |-> "O", s |-> "s1", u |-> 8, w |-> {}],
  [o |-> "resumes", r |-> "O", s |-> "s1", u |-> 9, w |-> {}],
  [o |-> "resumes", r |-> "O", s |-> "s1", u |-> 10, w |-> {}],
  [o |-> "resumes", r |-> "O", s |-> "s1", u |-> 11, w |-> {}],
  [o |-> "moves", p |-> 1, u |-> 12, w |-> {}],
  [o |-> "handed", p |-> 2, u |-> 13, w |-> {}],
  [o |-> "moved", p |-> 1, to |-> 2, u |-> 14, w |-> {}],
  [o |-> "arrives", p |-> 1, s |-> "s1", u |-> 15, w |-> {}],
  [o |-> "leaves", s |-> "s1", u |-> 16, w |-> {}],
  [k |-> "moved", o |-> "hears", on |-> "s1", r |-> "O", u |-> 17, w |-> {}],
  [k |-> "repoint", o |-> "takes", p |-> 1, s |-> "s1", u |-> 18, w |-> {}],
  [k |-> "moved", o |-> "relayed", s |-> "s1", u |-> 19, w |-> {}],
  [o |-> "resumes", r |-> "N", s |-> "s1", u |-> 20, w |-> {}],
  [k |-> "connect", o |-> "takes", p |-> 2, r |-> "N", s |-> "s1", u |-> 21, w |-> {}],
  [k |-> "connect", o |-> "takes", p |-> 2, r |-> "N", s |-> "s1", u |-> 22, w |-> {}],
  [o |-> "answer", p |-> 2, r |-> "N", s |-> "s1", u |-> 23, w |-> {}],
  [o |-> "answer", p |-> 2, r |-> "N", s |-> "s1", u |-> 24, w |-> {}],
  [k |-> "disconnect", o |-> "takes", p |-> 1, r |-> "N", s |-> "s1", u |-> 25, w |-> {}],
  [k |-> "done", kept |-> TRUE, o |-> "relayed", s |-> "s1", u |-> 26, w |-> {}],
  [o |-> "ends", p |-> 1, u |-> 27, w |-> {}],
  [o |-> "goes", s |-> "s1", u |-> 28, w |-> {}]>>]>>
====
