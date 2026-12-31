---- MODULE Traces ----
\* expect: refused
\* model: phone-pins
\* Three runs of the phone app's pins as they were before tyne-chat/tyne#1412, up to the step that the model refuses:
\* 1. an event puts its older copy in the place of the one that an answer has just stored;
\* 2. a list that a new session has overtaken goes on as it was, instead of asking again;
\* 3. an answer from before a new session, to a question that was no longer the last, counts.
EXTENDS Naturals
Traces == <<
<<
  [o |-> "change", k |-> "send", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "reread", v |-> 1, open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "announce", v |-> 1, open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "hear", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "change", k |-> "pin", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "change", k |-> "edit", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "change", k |-> "edit", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "open", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "serve", next |-> "nothing", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "close", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "reread", v |-> 4, open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "announce", v |-> 2, open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "answer", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 4, text |-> 4, there |-> TRUE]],
  [o |-> "reread", v |-> 3, open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 4, text |-> 4, there |-> TRUE]],
  [o |-> "change", k |-> "pin", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 4, text |-> 4, there |-> TRUE]],
  [o |-> "open", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 4, text |-> 4, there |-> TRUE]],
  [o |-> "close", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 4, text |-> 4, there |-> TRUE]],
  [o |-> "open", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 4, text |-> 4, there |-> TRUE]],
  [o |-> "hear", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 2, text |-> 1, there |-> TRUE]]
>>,
<<
  [o |-> "open", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "change", k |-> "send", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "serve", next |-> "others", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "reread", v |-> 1, open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "answer", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "announce", v |-> 1, open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "hear", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "change", k |-> "edit", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "close", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "change", k |-> "delete", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "open", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "announce", v |-> 3, open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "serve", next |-> "nothing", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "answer", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "reread", v |-> 2, open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "announce", v |-> 2, open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "close", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "hear", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "open", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "serve", next |-> "others", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "hear", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "answer", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "break", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "reconnect", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "more", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]]
>>,
<<
  [o |-> "open", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "change", k |-> "send", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "close", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "open", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "serve", next |-> "nothing", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "reread", v |-> 1, open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "answer", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "serve late", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "announce", v |-> 1, open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "change", k |-> "edit", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "change", k |-> "delete", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "late", v |-> 0, open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "announce", v |-> 3, open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "close", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "open", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "serve", next |-> "others", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "hear", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "break", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "reconnect", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "reread", v |-> 2, open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "late", v |-> 0, open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 1, text |-> 1, there |-> TRUE]]
>>
>>
====
