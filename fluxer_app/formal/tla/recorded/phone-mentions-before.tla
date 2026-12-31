---- MODULE Traces ----
\* expect: refused
\* model: phone-mentions
\* Four runs of the phone app's mentions as they were before tyne-chat/tyne#1412, up to the step that the model refuses:
\* 1. an answer without a mention that the app was told of takes it off;
\* 2. an answer shows and stores an older copy;
\* 3. an event puts its older copy in the place of the answer's;
\* 4. an answer to a question that was no longer the last counts.
EXTENDS Naturals
Traces == <<
<<
  [o |-> "change", k |-> "send", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "reread", v |-> 1, open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "announce", v |-> 1, open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "open", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "serve", next |-> "nothing", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "hear", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 1, text |-> 1, there |-> TRUE], stored |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "answer", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 1, text |-> 1, there |-> TRUE]]
>>,
<<
  [o |-> "change", k |-> "send", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "reread", v |-> 1, open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "open", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "serve", next |-> "others", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "answer", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "announce", v |-> 1, open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "change", k |-> "edit", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "again", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "reread", v |-> 2, open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "file", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "hear", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 1, text |-> 1, there |-> TRUE], stored |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "serve", next |-> "nothing", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 1, text |-> 1, there |-> TRUE], stored |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "change", k |-> "pin", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 1, text |-> 1, there |-> TRUE], stored |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "announce", v |-> 3, open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 1, text |-> 1, there |-> TRUE], stored |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "change", k |-> "edit", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 1, text |-> 1, there |-> TRUE], stored |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "change", k |-> "delete", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 1, text |-> 1, there |-> TRUE], stored |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "hear", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 3, text |-> 2, there |-> TRUE], stored |-> [v |-> 3, text |-> 2, there |-> TRUE]],
  [o |-> "answer", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 2, text |-> 2, there |-> TRUE], stored |-> [v |-> 2, text |-> 2, there |-> TRUE]]
>>,
<<
  [o |-> "open", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "again", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "serve", next |-> "nothing", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "answer", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "change", k |-> "send", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "file", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "break", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "serve late", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "reread", v |-> 1, open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "reconnect", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "announce", v |-> 1, open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "change", k |-> "embed", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "serve", next |-> "others", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "answer", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 2, text |-> 1, there |-> TRUE], stored |-> [v |-> 2, text |-> 1, there |-> TRUE]],
  [o |-> "hear", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 1, text |-> 1, there |-> TRUE], stored |-> [v |-> 1, text |-> 1, there |-> TRUE]]
>>,
<<
  [o |-> "open", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "again", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "serve late", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "late", v |-> 0, open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE], stored |-> [v |-> 0, text |-> 0, there |-> FALSE]]
>>
>>
====
