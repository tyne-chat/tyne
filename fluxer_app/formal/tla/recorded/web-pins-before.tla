---- MODULE Traces ----
\* expect: refused
\* model: web-pins
\* Six runs of the web app's pins as they were before tyne-chat/tyne#1412, up to the step that the model refuses:
\* 1. an edited pin gets onto a list that no answer has filled (tyne-chat/tyne#1481);
\* 2. an answer from before a new session counts;
\* 3. an answer that another request has overtaken counts;
\* 4. an answer brings an older copy than the app has heard of;
\* 5. a pin that was deleted with others at once stays (tyne-chat/tyne#1480);
\* 6. an old change, announced late, takes the pin off.
EXTENDS Naturals
Traces == <<
<<
  [o |-> "change", k |-> "send", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "open", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "serve", next |-> "others", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "reread", v |-> 1, open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "announce", v |-> 1, open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "hear", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "change", k |-> "pin", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "change", k |-> "embed", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "change", k |-> "embed", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "hear", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 3, text |-> 1, there |-> TRUE]]
>>,
<<
  [o |-> "open", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "serve", next |-> "nothing", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "close", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "break", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "reconnect", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "late", open |-> FALSE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]]
>>,
<<
  [o |-> "change", k |-> "send", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "reread", v |-> 1, open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "announce", v |-> 1, open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "change", k |-> "edit", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "change", k |-> "pin", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "open", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "hear", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "serve", next |-> "others", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "pins", v |-> 3, open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "hear", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "serve", next |-> "it", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "reread", v |-> 2, open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "late", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 3, text |-> 2, there |-> TRUE]]
>>,
<<
  [o |-> "open", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "serve", next |-> "others", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "change", k |-> "send", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "answer", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "reread", v |-> 1, open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "close", open |-> FALSE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "announce", v |-> 1, open |-> FALSE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "change", k |-> "pin", open |-> FALSE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "hear", open |-> FALSE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "open", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "pins", v |-> 2, open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "hear", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "close", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "serve", next |-> "others", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "change", k |-> "pin", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "change", k |-> "edit", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "change", k |-> "edit", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "reread", v |-> 4, open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "announce", v |-> 4, open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "hear", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "answer", open |-> FALSE, loaded |-> TRUE, seen |-> [v |-> 2, text |-> 1, there |-> TRUE]]
>>,
<<
  [o |-> "change", k |-> "send", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "reread", v |-> 1, open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "announce", v |-> 1, open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "open", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "hear", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "change", k |-> "pin", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "serve", next |-> "nothing", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "change", k |-> "edit", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "reread", v |-> 3, open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "change", k |-> "delete", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "answer", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 2, text |-> 1, there |-> TRUE]],
  [o |-> "announce", v |-> 3, open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 2, text |-> 1, there |-> TRUE]],
  [o |-> "announce", v |-> 4, open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 2, text |-> 1, there |-> TRUE]],
  [o |-> "pins", v |-> 2, open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 2, text |-> 1, there |-> TRUE]],
  [o |-> "hear", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 3, text |-> 3, there |-> TRUE]],
  [o |-> "hear", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 3, text |-> 3, there |-> TRUE]]
>>,
<<
  [o |-> "change", k |-> "send", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "reread", v |-> 1, open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "announce", v |-> 1, open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "change", k |-> "embed", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "hear", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "change", k |-> "embed", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "change", k |-> "pin", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "open", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "close", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "change", k |-> "embed", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "pins", v |-> 4, open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "serve", next |-> "nothing", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "hear", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "open", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "answer", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 5, text |-> 1, there |-> TRUE]],
  [o |-> "announce", v |-> 4, open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 5, text |-> 1, there |-> TRUE]],
  [o |-> "hear", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]]
>>
>>
====
