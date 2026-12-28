# The persona matcher in Lean

`matchPersona` decides who a message goes out as, from the tags of the account's personas. A mistake sends
a message as the wrong person. It is written twice, in TypeScript (`src/domains/persona/PersonaMatcher.ts`,
for the web app and the server) and in Dart (tyne-mobile, `lib/features/profile/domain/persona_matcher.dart`).
Here it is a third time, in Lean 4, where statements about it can be proved for every text and every list of
personas (tyne-chat/tyne#1385).

| File | What it is |
|---|---|
| `PersonaMatcher/Model.lean` | the matcher. Read it next to the TypeScript: the parts are the same. |
| `PersonaMatcher/Proofs.lean` | what is proved, with a list at the top |
| `Cases.lean` | the program that writes cases with the model's answers |
| `run.sh` | checks the proofs and the committed table; fetches Lean when it is not installed |
| `before.mjs` | compares the TypeScript matcher with an older version of itself, without the model |

## Proved

- Who speaks, and what is said, never depends on the order of the personas.
- Nor on how the emoji in the text are written: 🐉 and `:dragon:` are one character. Both apps need that, because their
  message boxes write emoji differently: the web's turns a typed `:dragon:` into 🐉, the phone's picker writes `:dragon:`,
  and a phone's keyboard 🐉.
- Nor on spaces around the message. The apps send a message without them, but show who will speak while it is typed
  (tyne-chat/tyne#1395).
- A match takes nothing out of the text but the tag, and spaces next to it.
- A tag that is in the text is heard: its persona speaks, or one with a better claim. (A matcher that never
  matches would satisfy all the rest.)
- A better claim is a longer tag, then a longer prefix, then a tag saved with the emoji itself and not its name, then
  the older persona.
- A selected persona never turns into the account, unless the message starts with a backslash. A backslash anywhere else
  is plain text.
- With nobody selected, a backslash is plain text.
- The composer, asked with the message as it is typed, shows who will speak when it is sent, unless the message is
  nothing but a tag.

They hold for any set of characters, any idea of what a space is and any table of emoji.

## From the model to the code

**Lean proves the model, not our code.** What ties them together is a table: `Cases.lean` asks the model for its
answer in about 900 cases, and the tests of both apps must give the same answers.

- here: `src/domains/persona/tests/PersonaMatcher.cases.jsonl`, run by `PersonaMatcherModel.test.ts`
- tyne-mobile: a copy, `test/features/profile/persona_matcher_cases.jsonl`, run by `persona_matcher_model_test.dart`

These are ordinary tests, so a change to either matcher that departs from the model fails without Lean installed.
Before a larger change, compare on random cases too:

```bash
formal/run.sh random 1 200000 > cases.jsonl
PERSONA_MATCHER_CASES=$PWD/cases.jsonl pnpm exec vitest run src/domains/persona/tests/PersonaMatcherModel.test.ts
# in tyne-mobile, with the file inside the checkout
PERSONA_MATCHER_CASES=build/cases.jsonl flutter test test/features/profile/persona_matcher_model_test.dart
```

## Comparing without the model

The model knows a few emoji and says what is right. These two know nothing about right, but they use the real thing.
Nothing runs them by itself.

**Web against phone.** The web app writes down its answers with its own emoji table, and the phone's matcher is asked the
same with the phone's. Run it after a change to how either app reads emoji, or to either app's `emojis.json`:

```bash
# in fluxer_app: every emoji, saved and written in every way, and 200,000 random texts
PERSONA_MATCHER_ANSWERS=/tmp/web.jsonl pnpm exec vitest run --config vitest.fork.config.ts src/features/persona/utils/PersonaTagEmoji.test.ts
# in tyne-mobile, with that file copied to build/
PERSONA_MATCHER_CASES=build/web.jsonl flutter test test/features/profile/persona_matcher_model_test.dart
```

The questions come from the web's table, so an emoji or a name that only the phone has is not asked for.

**New against old.** Before a rewrite of the TypeScript matcher is pushed, compare it with the version that people have.
Every difference it prints must be one that you meant:

```bash
node formal/before.mjs origin/tyne
```

It asks both about every short message, with every pair of short tags in plain text, and with every short tag made of
emoji. Longer texts and three personas are left to the random cases above.

## Changing the matcher

The tests of both apps compare the code with the table, but only `run.sh` shows that the proofs still hold and that the
table is the model's: run it after every change in this folder or to the table. The maintainers' check before a push does
that too; the nightly rebase does not, as nothing else can break a proof.

1. Change `Model.lean` first, and add the case to `groups` in `Cases.lean`.
2. `formal/run.sh` fails where a proof no longer holds. Either the change is wrong, or the statement was: then say so
   in the commit.
3. `formal/run.sh write <tyne-mobile>/test/features/profile/persona_matcher_cases.jsonl` writes the table and the copy.
   Never edit either by hand.
4. Change the TypeScript and the Dart until their tests pass, compare them ("Comparing without the model"), and commit in
   both repositories.

In VS Code, open this folder with the Lean 4 extension to see the state of a proof at each line.

## Not in the model

- `isUnfinishedPersonaTag` (its cases are a table of their own in both apps) and editing a message
  (`PersonaStore.matchEditMessage`, `matchEditMessage` in Dart).
- What the apps do before they ask: a message that is only a tag selects the persona and is not sent.
- How a text is read as characters (`readCharacters`, `_readCharacters` in Dart), which is where an emoji becomes one. The
  model starts from the characters. `Cases.lean` reads texts by the same rule, so the table of cases covers it, with a few
  emoji that both apps know. That every emoji of the apps' own tables is one character, by each of its names, is a test in
  each app: `PersonaTagEmoji.test.ts` in `fluxer_app`, `persona_matcher_order_test.dart` in tyne-mobile.
- The server, which has no emoji names. A reply typed in a phone's notification (`PersonaSelection.ts` in `fluxer_api`)
  matches an emoji tag only as it was saved (tyne-chat/tyne#1389).
- Dart's `trim` also takes off U+0085, which JavaScript's leaves.
