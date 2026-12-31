---- MODULE Traces ----
\* expect: refused
\* model: web-mentions
\* Four runs of the web app's mentions as they were before tyne-chat/tyne#1412, up to the step that the model refuses:
\* 1. a mention that was deleted with others at once stays (tyne-chat/tyne#1480);
\* 2. an answer without a mention that the app was told of takes it off;
\* 3. an answer brings an older copy;
\* 4. an answer brings a deleted mention back.
EXTENDS Naturals
Traces == <<
<<
  [o |-> "change", k |-> "send", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "reread", v |-> 1, open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "announce", v |-> 1, open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "file", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "change", k |-> "delete", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "hear", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "announce", v |-> 2, open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "hear", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 1, text |-> 1, there |-> TRUE]]
>>,
<<
  [o |-> "change", k |-> "send", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "reread", v |-> 1, open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "open", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "announce", v |-> 1, open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "serve", next |-> "others", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "hear", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "answer", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]]
>>,
<<
  [o |-> "change", k |-> "send", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "file", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "reread", v |-> 1, open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "open", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "close", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "serve", next |-> "nothing", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "announce", v |-> 1, open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "change", k |-> "pin", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "change", k |-> "embed", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "announce", v |-> 2, open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "hear", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "hear", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 3, text |-> 1, there |-> TRUE]],
  [o |-> "hear", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 3, text |-> 1, there |-> TRUE]],
  [o |-> "change", k |-> "delete", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 3, text |-> 1, there |-> TRUE]],
  [o |-> "answer", open |-> FALSE, loaded |-> TRUE, seen |-> [v |-> 1, text |-> 1, there |-> TRUE]]
>>,
<<
  [o |-> "change", k |-> "send", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "file", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "reread", v |-> 1, open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "open", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "serve", next |-> "others", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "announce", v |-> 1, open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "change", k |-> "delete", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "announce", v |-> 2, open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "hear", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "hear", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "close", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "answer", open |-> FALSE, loaded |-> TRUE, seen |-> [v |-> 1, text |-> 1, there |-> TRUE]]
>>
>>
====
