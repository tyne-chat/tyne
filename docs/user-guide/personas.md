# Personas

Personas let one Tyne account write as several people. Each persona has its own name, avatar,
banner, colour, pronouns and bio. A message you send as a persona shows the persona's name and
avatar instead of your account's.

This page covers making personas, choosing which one you write as, who can see what, and moving
personas in and out of Tyne. The web app and the desktop app work the same; where the Android and
iOS apps differ, this page says so (see also [Web and phone differences](#how-the-web-and-phone-apps-differ)).

## What personas are and who they are for

<!-- checked: fluxer_app/src/features/persona/AGENTS.md, fluxer_api/src/api/persona/AGENTS.md, fluxer_app/src/features/persona/components/PersonaProfilePopout.tsx, tyne-mobile/lib/features/profile/presentation/widgets/user_profile_view.dart -->

Personas are for plural systems, and for anyone who writes as more than one person: characters,
roles, alters, headmates. If you have used PluralKit, a persona is like a PluralKit member, and
Tyne can import a PluralKit export (see [Importing personas](#import-personas-from-pluralkit-or-a-tyne-export)).

Things to know before you start:

- **Personas belong to your account; they are not anonymous.** Anyone who opens a persona's
  profile card sees **Main account** with your account under it.
- **Renaming a persona changes its old messages too.** Messages remember which persona sent them,
  not a copy of its name, so a new name or avatar shows on everything it ever sent.
- You can have up to **250** personas.
- You see personas only after you make your first one: the persona button in the message box
  appears once you have at least one persona.

## Open your persona settings

<!-- checked: fluxer_app/src/features/user/components/settings_utils/SettingsConstants.tsx, fluxer_app/src/features/app/components/layout/UserArea.tsx, fluxer_app/src/features/persona/components/settings/PersonaSettingsTab.tsx, tyne-mobile/lib/features/settings/presentation/user_settings_nav.dart, tyne-mobile/lib/features/profile/presentation/widgets/user_profile_view.dart -->

- **Web and desktop:** click **User settings** (the gear next to your name, bottom left), then
  **Personas** under **Your account**.
- **Android and iOS:** open the **You** tab, tap the gear, then **Personas** under
  **Your account**.

You can also get there from the persona picker in the message box: **Manage Personas** on the web,
**Manage** on phones.

## Create a persona

<!-- checked: fluxer_app/src/features/persona/components/settings/PersonaSettingsTab.tsx, fluxer_app/src/features/persona/components/modals/PersonaEditModal.tsx, tyne-mobile/lib/features/profile/presentation/sheets/edit_persona_sheet.dart, fluxer_api/src/api/persona/AGENTS.md -->

1. Open persona settings (above).
2. Click **Add Persona**.
3. Fill in at least the **Display name**. Everything else is optional.
4. Click **Save changes** in the bar that appears (on phones, the save bar at the bottom).

The new persona is **Unlisted** until you change its visibility (see
[Who can see a persona](#who-can-see-a-persona-public-unlisted-and-private)).

## What you can set on a persona

<!-- checked: fluxer_app/src/features/persona/components/modals/PersonaEditModal.tsx, fluxer_app/src/features/persona/state/PersonaEditDrafts.ts, fluxer_app/src/features/ui/unsaved_changes/ForkDiscardChangesModal.tsx, fluxer_app/src/features/user/components/modals/tabs/my_profile_tab/AvatarUploader.tsx, fluxer_app/src/features/user/components/modals/tabs/my_profile_tab/BannerUploader.tsx, fluxer_app/src/features/persona/utils/PersonaColor.ts, tyne-mobile/lib/features/profile/presentation/sheets/edit_persona_sheet.dart, tyne-mobile/lib/features/profile/data/persona_edit_drafts.dart, tyne-mobile/lib/features/ui/settings/fork_discard_changes_sheet.dart, tyne-mobile/lib/features/ui/bottom_sheet/fork_unsaved_sheets.dart, tyne-mobile/l10n_fork/fork_en.arb, fluxer_api/src/api/persona/AGENTS.md -->

To edit a persona: in persona settings, click (tap) the persona in the list. The editor has these
fields (labels from the web app; the phone app's are close, shown in
brackets where they differ):

- **Display name** (**Display Name**): up to 100 characters. This is the name on its messages.
- **Aliases**: up to 10 other names, 100 characters each, that find this persona when you type,
  but are never shown. Use one for a name that is hard to type: a persona called `SΛTVRN` with the
  alias `saturn` comes up when you type "saturn". Aliases work in @ suggestions, the persona
  pickers, the settings list, the Personas gallery and the `from:` and `mentions:` search filters.
- **Pronouns**: up to 100 characters.
- **Avatar** and **Banner**: pictures for the persona. Without an avatar, your account's avatar
  shows.
- **Accent color**: the persona's colour. Without one, Tyne uses the main colour of the persona's
  avatar. The colour shows on mentions of the persona, its name while typing and its profile card.
- **About me**: the persona's bio, up to 4,096 characters. Links, emoji and Markdown work.
- **Persona Tags (Prefix & Suffix)** (**Persona Tags**): up to 5 tag pairs, each part at most 32
  characters. See [Write as a persona by typing its tag](#write-as-a-persona-by-typing-its-tag).
- **Don't match this persona's tags**: when on, typing one of this persona's tags does not switch
  to it; the tag is sent as written.
- **Signature Emojis**: emoji that always react as this persona, whichever persona you are using.
  Each emoji can belong to only one of your personas.
- **Visibility**: **Public**, **Unlisted** or **Private**.
- **Allow mentions by**: **Everyone**, **Only you** or **Nobody**.
- **Groups**: which of your persona groups it is in.

At the bottom of an existing persona's editor are **Duplicate Persona** and **Delete Persona**.

New pictures wait for **Save changes**, like the rest of the form. **Reset** asks before it drops
unsaved changes, as everywhere in settings (see [Unsaved changes](settings.md#unsaved-changes)); so
does **Cancel** on a copy you have changed. On the web, while the editor has unsaved changes,
closing it, Escape or closing the settings window does not close it: its bar flashes instead. In the
phone app, losing the connection does not close an editor with unsaved changes: the **Reconnecting**
screen waits until you have saved or discarded them. A notification, a link or a call that would
take you elsewhere asks first (**Discard unsaved changes?**): **Keep editing** stays in the editor,
**Discard changes** throws the changes away and goes on.

**Save changes** saves only the fields you changed in the editor. Anything saved on another device
or in another window while the editor was open stays, unless you changed the same field here: then
the save made last wins.

If the editor closes before you save anyway (the app or window closes, the web app reloads to
update, or the phone stops the app in the background), Tyne keeps your changes on this device for 30
days. Open the same persona again (or **Add Persona**, or **Duplicate Persona** on the same persona)
and they come back, with **Restored unsaved changes** and when you made them in the bar. Only the
fields you changed come back: anything saved since on another device stays. New pictures are not
kept; pick them again. Signing out removes the kept changes.

## Set a display tag

<!-- checked: fluxer_app/src/features/persona/components/settings/PersonaSettingsTab.tsx, fluxer_app/src/features/persona/components/PersonaTag.tsx, tyne-mobile/lib/features/settings/presentation/widgets/user_persona_settings.dart, tyne-mobile/l10n_fork/fork_en.arb -->

The display tag is one label for your whole account, such as a system name. It shows after the
name of every one of your personas on messages. Clicking it opens your account's profile.

To set it: in persona settings, under **Display tag**, fill in **Tag Text** (up to 32 characters)
and, if you like, an icon with **Upload icon** (**Upload Icon** on phones). On the web the icon
must be smaller than 10 MB. The preview shows how it will look. If the display tag is changed on
another device while persona settings is open, the page shows the new tag text and icon, except a
part you have changed there and not saved yet.

If you set no display tag, your account's profile picture shows after your personas' names
instead.

## Who can see a persona: public, unlisted and private

<!-- checked: fluxer_app/src/features/persona/components/modals/PersonaEditModal.tsx, fluxer_app/src/features/persona/components/PersonaProfilePopout.tsx, fluxer_app/src/features/persona/components/PersonasPill.tsx, fluxer_api/src/api/persona/AGENTS.md, fluxer_api/src/api/persona/PersonaService.ts, fluxer_common/js/fluxer-schema/src/domains/persona/PersonaMentionableBy.ts -->

Whatever its visibility, a persona's **name and avatar always show** where it speaks: on its
messages, reactions, typing indicator and signals. Visibility decides who can open its profile and
whether it is listed.

| | Its profile card (bio, banner, pronouns) | Listed in your **Personas (N)** | In other people's @ suggestions (until you choose **Allow mentions by**) |
|---|---|---|---|
| **Public** | Anyone who clicks it | Yes | Yes |
| **Unlisted** (the default) | Anyone who clicks it | No | Yes |
| **Private** | Only you. Others see **This persona's profile is private.** | No | No |

Even a private persona's profile card shows **Main account**, so people can see it is yours.

To change visibility: open the persona's editor and pick under **Visibility**, then save. To change
many at once, see [Change many personas at once](#change-many-personas-at-once).

## Choose who gets a persona in @ suggestions

<!-- checked: fluxer_app/src/features/persona/components/modals/PersonaEditModal.tsx, fluxer_app/src/features/persona/utils/PersonaMentionSetting.ts, fluxer_common/js/fluxer-schema/src/domains/persona/PersonaMentionableBy.ts, fluxer_api/src/api/persona/PersonaService.ts, fluxer_api/src/api/channel/controllers/ChannelPersonaMentionController.ts -->

**Allow mentions by** decides who sees the persona when typing `@` and in the `from:` and
`mentions:` search suggestions:

- **Everyone**: anyone can find it.
- **Only you**: only your account finds it.
- **Nobody**: left out of suggestions, yours too.

Until you pick one, it follows visibility: **Only you** for a private persona, **Everyone**
otherwise. **Follow Visibility** goes back to that.

This is a tidiness setting, not a privacy one. It hides nothing else: the persona still speaks, its
profile still follows **Visibility**, and a mention someone already has still works. It is handy
for a persona you keep as a copy of someone else's, so it does not crowd their suggestions. In
settings, a persona set to **Nobody** shows a struck-through @.

## Mention a persona

<!-- checked: fluxer_app/src/features/lexical/composer/useLexicalAutocomplete.ts, fluxer_api/src/api/persona/PersonaService.ts, fluxer_api/src/api/channel/controllers/ChannelPersonaMentionController.ts, fluxer_messages/src/mention_extractor.rs, fluxer_app/src/features/persona/utils/PersonaMentionStyle.ts -->

Type `@` and start typing. Personas of the community's members (or, in a DM, of the people in it)
show among the suggestions, as their **Allow mentions by** allows. You can find a persona by its name, an alias,
its owner's display tag, or its owner's username or nickname.

A persona mention shows the persona's name in its colour. It notifies the account that owns the
persona, like mentioning that person.

## Choose which persona you write as

<!-- checked: fluxer_app/src/features/persona/components/PersonaComposerPill.tsx, fluxer_app/src/features/persona/components/PersonaPickerSheet.tsx, fluxer_app/src/features/channel/components/LexicalChannelTextareaContent.tsx, fluxer_app/src/features/channel/components/textarea/TextareaPlusMenu.tsx, tyne-mobile/lib/features/chat/presentation/widgets/composer/persona_composer_pill.dart, tyne-mobile/lib/features/chat/presentation/sheets/persona_picker_sheet.dart -->

Next to the **+** button in the message box is a round button with the avatar of whoever your next
message goes out as. Hover it on the web to read who, for example
"Sending as @yourname (Manual) - Click to switch persona".

To switch: click (or tap) that button and pick a persona. To go back to your account, pick
**Root Account (Default)** at the top of the list. The picker also has a search box, **Recent
Personas** and the mode switch (below).

On the web you can hide the button: click **+**, then **Customize**, and untick
**Show personas button**. You can still switch by typing tags.

In new threads and forum posts on phones, the persona shows as a **Sending as** (or
**Posting as**) row above the message field instead; tap it to switch.

### Manual or Last used

<!-- checked: fluxer_app/src/features/persona/components/settings/PersonaSettingsTab.tsx, tyne-mobile/l10n_fork/fork_en.arb, fluxer_app/src/features/persona/AGENTS.md -->

**Active persona mode**, in persona settings and at the top of the picker:

- **Manual**: untagged messages go out as the persona you picked. A tag applies to that message
  only.
- **Last used** (**Last Used** on phones): untagged messages go out as whoever spoke last. Sending
  with a tag switches to that persona.

### One persona everywhere, or one per channel

**Persona applies to**, in persona settings:

- **Everywhere**: one persona for all channels.
- **In each channel**: each channel remembers its own persona. A channel you have not picked one in
  starts as your account. The picker then says **Only for this channel**, and the persona button in
  the message box has a small **#** on its corner.

Your choice is saved to your account, so your other devices follow it.

With **Everywhere**, you can also pick from the settings list: **Set Active** on a persona, and
**Active** to turn it off again. These buttons are not shown with **In each channel**.

## Write as a persona by typing its tag

<!-- checked: fluxer_common/js/fluxer-schema/src/domains/persona/PersonaMatcher.ts, fluxer_app/src/features/persona/utils/PersonaTagEmoji.ts, tyne-mobile/lib/features/profile/domain/persona_matcher.dart, tyne-mobile/lib/features/chat/utils/composer/fork_persona_tag_selection.dart, fluxer_app/src/features/persona/AGENTS.md -->

Tags work like PluralKit's proxy tags. Give a persona a prefix, a suffix or both, then wrap a
message in them. With the prefix `a:`, sending `a: hello` sends "hello" as that persona. With the
pair `[` and `]`, sending `[hello]` does the same.

- The tag is taken off the message.
- If two personas' tags both fit, the longest tag wins.
- Tags must match exactly, capitals included: `A:` is not `a:`. An emoji and its name count as the
  same: the tag 🦊 also matches `:fox:`, and the reverse. So use an emoji for one persona only, not
  the emoji for one and its name for another: the persona with the emoji itself would always win.
- An emoji with a skin tone is an emoji of its own: the tag 👍 does not match 👍🏽.
- Each tag can belong to only one of your personas.
- In **Manual** mode a tag changes only that message; in **Last used** mode it also switches to
  that persona.
- **A message that is only a tag selects the persona without sending anything.** Send `a:` on its
  own to switch to that persona. With a file attached, the tag instead names who sends the file.

### Send one message as your account

While a persona is selected, start the message with a backslash:

| You send | What happens |
|---|---|
| `\ hello` | "hello" goes out as your account; the persona stays selected. |
| `\\ hello` | "hello" goes out as your account, and the persona is unselected. |
| `\\` alone | Nothing is sent; the persona is unselected. |

With no persona selected, a backslash is just text.

## Change which persona sent a message

<!-- checked: fluxer_app/src/features/channel/components/MessageActionMenu.tsx, fluxer_app/src/features/channel/components/InlineEditControls.tsx, tyne-mobile/lib/features/chat/presentation/widgets/message_actions/message_bottom_sheet.dart, fluxer_app/src/features/persona/AGENTS.md -->

On your own message, open its menu and choose **Change persona** (**Change Persona** on phones).
This works on forwards too, even though their content cannot be edited.
On the web and in the desktop app it is greyed out in a closed or locked post or thread that does not
take edits, and the reason shows when you point at it.

While editing a message's text you can also:

- start it with another persona's tag to switch to that persona;
- start it with `\` to make it your account's message again.

If the message's text already began with `\`, that backslash is part of the text and changes
nothing.

## React as a persona

<!-- checked: fluxer_app/src/features/persona/AGENTS.md, fluxer_app/src/features/ui/action_menu/items/EmojiContextMenuItems.tsx, fluxer_app/src/features/channel/components/MessageReactions.tsx, fluxer_app/src/features/persona/components/PersonaReactAsModal.tsx, fluxer_app/src/features/persona/components/settings/PersonaSettingsTab.tsx, tyne-mobile/lib/features/emoji/presentation/sheets/emoji_info_bottom_sheet.dart, tyne-mobile/lib/features/chat/presentation/widgets/message_actions/message_bottom_sheet.dart, tyne-mobile/lib/features/chat/presentation/widgets/messages/persona_reaction_chip_caret.dart -->

A reaction goes out as, in this order: the persona whose **signature emoji** it is; the persona
whose tag is in your message box; otherwise the persona you have selected.

To react as a particular persona:

- **Web and desktop:** right-click a reaction on the message, an emoji in the emoji picker, or a
  quick reaction, and choose **React as...**. Each row toggles that identity's reaction; the list
  stays open until you close it (**Done**, Escape, or a click outside).
- **Phones:** long-press a message, then long-press one of the quick reactions at the top (or
  long-press an emoji in the picker while reacting), and tap **React as...**.

Several of your personas can each react with the same emoji. Once one of yours has, the reaction
shows a small caret, and clicking (tapping) it opens **Your reactions** instead of reacting, so you
can see and change which of your identities reacted.

To keep it simple, turn off **React as several personas at once** (persona settings, under
**Reactions**). Then each emoji has only one reaction from your account: clicking a reaction you
already have removes it, and **React as...** swaps which persona it is from.

### Frequently used emoji for a persona

Right-click (long-press on phones) an emoji in the picker and choose **Mark as frequently used by this
persona**. Emoji marked like this come first in the picker's **Frequently used** section and in quick
reactions: the ones you marked for your account, then the active persona's. (**Pin to emoji picker**
is something else: the picker's **Pinned** section, the same for all personas.)

<!-- checked: fluxer_app/src/features/persona/AGENTS.md, fluxer_app/src/features/i18n/fork_locales/en-US/messages.po, tyne-mobile/lib/features/emoji/presentation/sheets/emoji_info_bottom_sheet.dart -->

## Forward as a persona

<!-- checked: fluxer_app/src/features/persona/components/ForwardAsPersonaRow.tsx, tyne-mobile/lib/features/chat/presentation/widgets/forward/forward_as_persona_row.dart, fluxer_app/src/features/persona/AGENTS.md -->

The **Forward** dialog has a **Forward as** row: it shows who the forward and its comment go out
as, and lets you change it. It starts as the persona you were using where you started the forward.
A tag in the comment also decides who forwards. Picking here does not change your selection in any
channel.

## Persona profiles and the Personas gallery

<!-- checked: fluxer_app/src/features/persona/components/PersonaProfilePopout.tsx, fluxer_app/src/features/persona/utils/PersonaOwnerDm.ts, tyne-mobile/lib/features/profile/presentation/widgets/user_profile_view.dart, fluxer_app/src/features/persona/components/PersonaTag.tsx, fluxer_app/src/features/persona/components/PersonasPill.tsx, fluxer_app/src/features/persona/utils/PersonaGalleryMessages.ts, fluxer_app/src/features/persona/components/gallery/PersonaGallery.tsx, fluxer_app/src/features/persona/components/gallery/PersonaGalleryDetail.tsx, fluxer_app/src/features/persona/components/PersonaProfileMobileSheet.tsx, tyne-mobile/lib/features/profile/presentation/sheets/persona_gallery_sheet.dart, tyne-mobile/lib/features/profile/AGENTS.md -->

On a message from a persona:

- click the persona's **name or avatar** to open its profile card;
- click the **display tag** after the name to open the account's profile.

A persona's profile card shows its banner, avatar, name, pronouns and bio (unless it is private),
then **Main account**. On someone else's persona it has **Message**, which opens a DM with the
account. If you have blocked the account, **Message** reads **Open DM** and asks first, as on the
account's own profile. On your own it has **Edit persona**. On phones, in the app and in the
browser, the card is laid out like an account's: **Message** under the name, then the bio under
**About me**, and the full card in the Personas list is too. Click the persona's name on the card to
open its full profile.

### See all of someone's personas

On a profile, **Personas (N)** sits after the name and display tag. N is the number of public
personas. It shows once the account has a public persona; on your own profile it always shows.

Click it to open the account's personas. You can search, sort (**Name (A–Z)** or **Most used**)
and view them as **Gallery**, **List** or **Avatars**. Click one to see its full card; use the
arrows (or swipe on a phone) to go to the next.

In your own gallery you also get **Recently used** sorting and **Show unlisted and private**, which
adds your other personas, marked. Others see only your public personas, and cannot sort by
**Recently used**.

If none of your personas is public, your gallery offers **Choose personas to feature**, which opens
your settings ready to make some public.

## Organise personas in groups

<!-- checked: fluxer_app/src/features/persona/utils/PersonaGroupMessages.ts, fluxer_app/src/features/persona/components/settings/PersonaSettingsTab.tsx, fluxer_app/src/features/persona/components/settings/PersonaGroupSection.tsx, fluxer_api/src/api/persona/AGENTS.md, tyne-mobile/l10n_fork/fork_en.arb -->

Groups sort your personas, like PluralKit's groups. Only you see them. A persona can be in any
number of groups; you can have up to 250 groups.

- **Make a group:** in persona settings, click **New group** (**New Group** on phones) and name it.
- **Put a persona in a group:** in its editor, under **Groups**, tick the group (on phones,
  **Add to Group**). Or select several personas and use **Add to group**.
- **Rename or delete a group:** open the group's **⋯** menu. Deleting a group keeps its personas.

With at least one group, the settings list shows a section per group, then **Not in a group**.
Click a section's header to fold it; folds are remembered on that device only.

## Change many personas at once

<!-- checked: fluxer_app/src/features/persona/components/settings/PersonaBulkSelection.tsx, fluxer_app/src/features/persona/utils/PersonaBulkMessages.ts, tyne-mobile/lib/features/settings/presentation/widgets/persona_bulk_edit.dart -->

In persona settings:

1. Optionally filter the list with the chips **All**, **Public**, **Unlisted** and **Private**.
2. Click **Select**, then tick personas, or **Select all** for what the search and chips show.
3. Use the bar: **Make public**, **Make unlisted**, **Make private**, **Mentions**, the group
   actions, or delete.

Making personas public or private, and deleting them, ask first. Visibility and mention changes end
with a message offering **Undo**.

## Copy a persona

<!-- checked: fluxer_app/src/features/persona/components/modals/PersonaEditModal.tsx, fluxer_app/src/features/persona/AGENTS.md, tyne-mobile/lib/features/profile/AGENTS.md, tyne-mobile/lib/features/profile/presentation/sheets/persona_copy_bar.dart -->

To start a new persona from an existing one: open its editor and click **Duplicate Persona**. The
button is off while the editor has unsaved changes: save or reset first.

The copy is called, for example, "Lyra (2)" and has the same pictures, colours, aliases, pronouns,
bio, visibility, mention setting and groups. It starts **without tags and signature emojis**,
because each of those can belong to only one persona.

The copy is not made until you click **Create** in the **Copy of …** bar; **Cancel** drops it. A
**New Persona** badge on its banner tells it apart from the original.

## Block one of someone's personas

<!-- checked: fluxer_app/src/features/persona/utils/PersonaBlockActions.tsx, fluxer_app/src/features/persona/components/PersonaBlockControls.tsx, fluxer_app/src/features/persona/components/gallery/PersonaGalleryDetail.tsx, fluxer_app/src/features/persona/components/PersonaProfileMobileSheet.tsx, fluxer_api/src/api/persona/AGENTS.md, fluxer_app/src/features/persona/AGENTS.md, tyne-mobile/lib/features/profile/presentation/widgets/user_profile_view.dart, tyne-mobile/lib/features/profile/presentation/widgets/persona_block_actions.dart, tyne-mobile/lib/features/profile/presentation/menus/items/safety.dart, tyne-mobile/lib/features/profile/presentation/menus/items/fork_persona_block.dart, tyne-mobile/l10n_fork/fork_en.arb -->

You can block one persona without blocking the person. It works like blocking an account (see
[Messaging](messaging.md#block-someone)), from the same places:

- **Its menu:** right-click the persona's name on a message (long-press on phones) and choose
  **Block persona**, just above the account's **Block**.
- **Its profile:** open the **⋯** next to **Message** and choose **Block** (**Block persona** in
  the phone app). On computers that is the persona's full profile: click its name on a message,
  then its name on the card. On phones, tap its name on a message; the **⋯** is at the top right.

Then confirm. On the web, hold Shift to skip the confirmation.

Its messages are then collapsed like a blocked user's, and hidden entirely if you turned on
**Hide messages from blocked users** (see [Messaging](messaging.md#block-someone)). Nothing else changes: the persona still shows in lists, suggestions, mentions,
reactions and typing, its mentions still notify you, the account's other personas are not
affected, and its owner is not told.

To unblock, choose **Unblock persona** in the same menu, or on its profile use the unblock button
next to **Message** (a crossed-out circle) or **Unblock** in its **⋯**. Blocked personas are not
listed in your **Blocked users** settings.

## Import personas from PluralKit or a Tyne export

<!-- checked: fluxer_app/src/features/persona/components/modals/PluralKitImportModal.tsx, fluxer_app/src/features/persona/components/modals/PersonaImportReview.tsx, fluxer_app/src/features/persona/AGENTS.md, fluxer_common/js/fluxer-schema/src/domains/persona/PluralKitFormat.ts, fluxer_api/src/api/persona/AGENTS.md -->

Import is on the **web and desktop app only**.

1. In persona settings, click **Import**.
2. If you already have personas, Tyne offers to **Export** a backup first. You can **Skip** it.
3. Choose a PluralKit export (`.json`) or a Tyne export (`.zip`), or drag it in. For a Tyne export,
   pick the `.zip` itself, not the unzipped folder.
4. Tyne compares the file with your personas. If there is nothing to decide, it imports straight
   away. Otherwise it shows a review.
5. In the review, decide what you want, read what the footer says **Import** will do, then click
   **Import**.

The review lists new members, exact matches and personas not in the file, then asks about:

- members that **might be one of your personas**: pick which, or **None of these**;
- members whose **tag is already taken**: **Skip**, or add them with another tag;
- personas that are **different in your file**: **Use the file's**, **Keep both** (the file's comes
  in as a copy), or **Use Tyne's**;
- personas **deleted** in Tyne: **Leave deleted** or **Bring back**;
- your **display tag**, if the file has a different one.

Every choice starts on the option that changes nothing. **An import never deletes a persona**, and
it overwrites one only where you choose the file's version.

What comes over from PluralKit: each member's name (its display name only if it has no name),
pronouns, description (as the bio), colour, avatar (the proxy avatar if it has one), banner and
proxy tags. PluralKit groups are not imported. Up to 5 proxy tags per member come over, each at
most 32 characters; Tyne tells you if some were left out.

PluralKit's privacy settings become visibility: all public becomes **Public**, hidden only from the
member list becomes **Unlisted**, anything else private becomes **Private**. A member with no
privacy settings becomes **Unlisted**.

## Export your personas

<!-- checked: fluxer_app/src/features/persona/components/settings/PersonaSettingsTab.tsx, fluxer_api/src/api/persona/PersonaExportService.ts, fluxer_common/js/fluxer-schema/src/domains/persona/PluralKitFormat.ts -->

On the web or desktop app: persona settings, **Export**. You get a `.zip` with:

- `pluralkit.json`: your personas as a PluralKit export file;
- `tyne.json`: what PluralKit has no place for;
- the avatars, banners and display tag icon as files;
- `README.txt`, explaining how to bring them back.

To bring them back into Tyne, import the `.zip` (above). To move them to PluralKit, follow
`README.txt`: PluralKit takes `pluralkit.json`. Images that came from PluralKit and were not
changed link back to PluralKit; the others link to this Tyne instance and work as long as your
account keeps them.

The export's `README.txt` explains how to bring the personas back with **Import**.

## Delete and restore a persona

<!-- checked: fluxer_app/src/features/persona/components/modals/PersonaEditModal.tsx, fluxer_app/src/features/persona/components/settings/DeletedPersonasSection.tsx, fluxer_api/src/api/persona/AGENTS.md, tyne-mobile/lib/features/settings/presentation/widgets/deleted_personas_section.dart -->

To delete a persona: open its editor, click **Delete Persona** and confirm. To delete several,
select them (see [Change many personas at once](#change-many-personas-at-once)).

A deleted persona still shows on its old messages, but nobody can pick it, and it no longer counts
towards your 250. Its tags and signature emojis become free for your other personas.

To bring one back:

1. Go to the end of persona settings, to **Deleted personas**.
2. Click **Show deleted personas**.
3. Click **Restore** on the persona.

It comes back as the same persona, with its history. If another persona took one of its tags or
signature emojis meanwhile, it comes back without them, and Tyne tells you which.

## How the web and phone apps differ

<!-- checked: tyne-mobile/l10n_fork/fork_en.arb, tyne-mobile/lib/features/settings/presentation/widgets/user_persona_settings.dart, tyne-mobile/lib/features/profile/AGENTS.md, fluxer_app/src/features/persona/AGENTS.md -->

| | Web and desktop | Android and iOS |
|---|---|---|
| Create, edit, duplicate, delete, restore | Yes | Yes |
| Display tag, groups, selecting many | Yes | Yes |
| Import and export | Yes | **No** |
| Hide the persona button | **+**, **Customize**, **Show personas button** | No |
| React as a persona | Right-click an emoji or reaction, **React as...** | Long-press an emoji, **React as...** |
| Mode descriptions | "Untagged messages send as the persona you picked…" | "Always sends as selected persona until changed." / "Auto-switches to the persona used in your last message." |

## Common problems

<!-- checked: fluxer_common/js/fluxer-schema/src/domains/persona/PersonaMatcher.ts, fluxer_app/src/features/persona/AGENTS.md, tyne-mobile/l10n_fork/fork_en.arb, tyne-mobile/lib/features/profile/AGENTS.md, fluxer_api/src/api/persona/AGENTS.md, fluxer_app/src/features/persona/components/modals/PluralKitImportModal.tsx -->

### My message went out as the wrong persona

- Check the round button in the message box: it shows who the next message goes out as.
- In **Last used** mode, any tagged message switches you to that persona. Use **Manual** if you
  want the selection to stay put.
- With **In each channel**, each channel has its own choice; a channel you never picked in sends as
  your account.
- Your selection is shared by your devices: picking a persona on your phone changes it on your
  computer too.
- A tag must match exactly, capitals included, and must not belong to a persona with **Don't match
  this persona's tags** on.
- A message starting with `\` goes out as your account while a persona is selected.
- Right after opening the app, your personas may still be loading. On phones, Tyne holds the
  message and says **Not sent: your personas haven't loaded yet.**, sometimes offering
  **Send anyway** as your account. On the web, a message sent in that moment goes out as your
  account.
- To fix a message already sent, use **Change persona** on it.

### A persona doesn't show in @ suggestions

- Check its **Allow mentions by**. Someone else's persona shows only when set to **Everyone**; a
  private persona that was never changed is **Only you**. Your own show unless set to **Nobody**.
- Only personas of members of that community, or of the people in that DM, are suggested.
- Try its name or an alias; the display text may use letters your keyboard doesn't type.

### I can't see someone's persona profile

- The persona is **Private**: its card says **This persona's profile is private.** Its name and
  avatar still show on messages.
- **Personas (N)** lists only public personas. Unlisted ones open only from their messages.
- If you can't see the account's own profile, you can't see its personas list either.

### My import didn't do what I expected

- Import is on the web and desktop app only.
- Choose the `.zip` file of a Tyne export, not the unzipped folder.
- "No "members" array found in this export file." means the file is not a PluralKit system export.
- Members that were skipped, or tags left out, are listed when the import ends. A member with no
  name is skipped.
- Nothing you didn't choose is changed. To get the file's version of a persona, choose **Use the
  file's** in the review.
- If an image can't be downloaded, the persona is imported without it (or keeps the one it had).
