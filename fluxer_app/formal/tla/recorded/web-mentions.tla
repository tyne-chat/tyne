---- MODULE Traces ----
\* expect: pass
\* model: web-mentions
\* Four runs of the web app's mentions, of 2026-12-30. In this order, the model refuses them with one of these mistakes in
\* place of a rule (`ListSlips`, formal/README.md): "as answered", "stays", "since".
\* The last one has the kinds of step that the others lack.
EXTENDS Naturals
Traces == <<
<<
  [o |-> "change", k |-> "send", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "open", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "serve", next |-> "nothing", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "reread", v |-> 1, open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "announce", v |-> 1, open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "change", k |-> "delete", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "hear", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "answer", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "announce", v |-> 2, open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "close", open |-> FALSE, loaded |-> TRUE, seen |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "file", open |-> FALSE, loaded |-> TRUE, seen |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "open", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "close", open |-> FALSE, loaded |-> TRUE, seen |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "hear", open |-> FALSE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "open", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]]
>>,
<<
  [o |-> "change", k |-> "send", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "open", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "file", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "serve", next |-> "others", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "break", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "reconnect", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "close", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "reread", v |-> 1, open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "late", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "serve", next |-> "nothing", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "announce", v |-> 1, open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "hear", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "open", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "change", k |-> "delete", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "serve", next |-> "others", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "close", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "open", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "announce", v |-> 2, open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "hear", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "serve", next |-> "nothing", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "answer", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "late", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "late", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]]
>>,
<<
  [o |-> "change", k |-> "send", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "reread", v |-> 1, open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "file", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "announce", v |-> 1, open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "change", k |-> "delete", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "hear", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "open", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "serve", next |-> "nothing", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "announce", v |-> 2, open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "close", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "answer", open |-> FALSE, loaded |-> TRUE, seen |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "open", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 1, text |-> 1, there |-> TRUE]],
  [o |-> "hear", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "close", open |-> FALSE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "open", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]]
>>,
<<
  [o |-> "change", k |-> "send", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "reread", v |-> 1, open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "break", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "announce", v |-> 1, open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "change", k |-> "embed", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "change", k |-> "edit", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "change", k |-> "pin", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "reread", v |-> 3, open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "announce", v |-> 4, open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "change", k |-> "edit", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "file", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "reread", v |-> 5, open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "announce", v |-> 3, open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "announce", v |-> 5, open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "reconnect", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "open", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "serve", next |-> "it", open |-> TRUE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "close", open |-> FALSE, loaded |-> FALSE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "answer", open |-> FALSE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "open", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "more", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "serve", next |-> "nothing", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 0, text |-> 0, there |-> FALSE]],
  [o |-> "answer", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 5, text |-> 5, there |-> TRUE]],
  [o |-> "close", open |-> FALSE, loaded |-> TRUE, seen |-> [v |-> 5, text |-> 5, there |-> TRUE]],
  [o |-> "open", open |-> TRUE, loaded |-> TRUE, seen |-> [v |-> 5, text |-> 5, there |-> TRUE]]
>>
>>
====
