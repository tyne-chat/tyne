# Bob cannot tell: what it takes to hide a message

> If Bob may not see a message, then everything he gets is the same whether the server has that message or not.

That is a stronger sentence than "Bob never gets a hidden message". It also covers what he could work out, from an id, an
error or a list. And it compares two runs of the server, so that no single run can break it (a *hyperproperty*; this one is
called noninterference).

`Secrecy.lean` is a model of it in [Veil](https://github.com/verse-lab/veil), a language like TLA+'s in Lean 4. It
has **both runs in one model**: two servers, `left` and `right`, and one Bob who asks both the same things.

- What Bob may see happens on both servers.
- What he may not see (a message sent, edited or deleted) happens on one of them only, at any time, or on both with
  different words.
- After every answer and every live event the two are compared. If they differ, a flag goes up, and it must never go up.

So the sentence about two runs is an ordinary promise about one. It is proved for any number of messages, channels, texts
and requests, for a server that follows the ten rules below.

```bash
fluxer_api/formal/secrecy/run.sh                              # the proof and the questions: five minutes
fluxer_api/formal/secrecy/run.sh proof                        # do the theorems hold? one minute
fluxer_api/formal/secrecy/run.sh kernel                       # the same, without believing the solver: one minute
fluxer_api/formal/secrecy/run.sh questions no-checksLast      # one question
fluxer_api/formal/secrecy/run.sh story no-checksLast          # the steps that led to its failure
```

It needs Docker and Python. `docs/veil.md` has what to know about Veil, and what the first run builds.

## The theorems

| Theorem | In words |
|---|---|
| `same_words` | He never gets other words from one server than from the other. |
| `same_ids` | Nor can he tell from an id, an error or a list that something is there. |

The second is much stricter, and a chat system may well promise only the first.

The proof needs one thought, in two invariants (`readable_there`, `readable_says`): what Bob may read right now is the same
on both servers.

## The rules

Each is a switch, and `questions.txt` has a question for each: without it, the search looks for a way for Bob to tell, in
every order of steps with two messages.

| Rule | In words | Without it he can tell |
|---|---|---|
| `liveFiltered` | A live event goes to those who may see its channel. | words, signs |
| `editsFiltered` | One about an old message goes to those who may read that message. | words, signs |
| `bulkFiltered` | The same when many are deleted at once. | signs |
| `hidesQuoted` | A live reply brings the original only to those who may read it. | words |
| `asksAccess` | A question is taken only after a look at his access. | nothing more, as long as `checksLast` holds |
| `checksLast` | His access counts when the answer leaves, not when the question came. | words |
| `forwardChecks` | Only what he may read can be forwarded. | words |
| `probeFiltered` | To edit or delete what he may not read says "unknown message". | signs |
| `listsFiltered` | Lists have only the channels that he may see. | nothing more, as long as `pointerFollows` holds |
| `pointerFollows` | The "last message" of a channel is the last one that he may read. | signs |

"May read" is: he sees the channel, and has its history or the message is newer than the server's history cutoff.

## What it assumes

- **Until he is let in.** When he is given a channel with its history he is supposed to see it, so the step `change` only
  opens a channel once what he can read there is the same on both.
- **Other people act the same** on both servers where Bob can see it. If Alice repeats a secret in public, that is not for
  the server to prevent.
- **No clocks.** How long an answer takes is not compared.
- **A message is stored and delivered in one step.**

## What it does not say

- **That the server follows the rules.** The model says what is enough, and nothing about the code. No recorded runs are
  compared with it, as they are for the apps' models in `fluxer_app/formal/`.
- **Anything about what is not in it:** push notifications, attachments, threads, search, mention counts, voice, visitors
  who have not joined, and servers so large that members get fewer events.
- **That ten rules are enough for a real server.** They are for the model, which has the words of a message, its id, and the
  last message of a channel. A real server sends many more fields, and each could be a sign of its own.
