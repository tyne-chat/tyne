# Signals and the signal bar

The signal bar is a row of emoji above the message box. Each emoji is a signal. Anyone who can write
in the conversation can switch a signal on or off, and everyone there sees who has which signal on.
Use them to show something at a glance without writing a message. What each signal means is up to
the people who set up the bar; hover it (long-press on phones) to read its label.

The web app and the desktop app work the same; where the Android and iOS apps differ, this page says
so.

## What the signal bar is

<!-- checked: fluxer_api/src/api/signal_bar/AGENTS.md, fluxer_app/src/features/signal_bar/AGENTS.md, fluxer_app/src/features/signal_bar/components/SignalBar.tsx, fluxer_app/src/features/i18n/fork_locales/en-US/messages.po -->

- **One bar for the whole instance.** Every community and DM that has the bar shows the same
  signals, chosen by the managers of one community the instance's admins picked. If your instance
  has no signal bar set up, you will not see one anywhere.
- **Off until someone switches it on.** In a community, its managers choose the channels. In a DM
  or group DM, anyone in it can switch it on. See [Switch the bar on](#switch-the-bar-on-in-a-community-or-dm).
- **A lit signal shows who has it on.** A signal someone has on is in colour, with up to three
  small avatars of the people (or personas) who have it on, then `+N` for the rest. Signals nobody
  has on are dimmed.
- **Hover a signal** on the web to see its label and, if it is on, the names of everyone who has it
  on, one per line.

## Switch a signal on or off

<!-- checked: fluxer_app/src/features/signal_bar/components/SignalBar.tsx, fluxer_app/src/features/signal_bar/state/SignalBarStore.ts, fluxer_api/src/api/signal_bar/AGENTS.md, tyne-mobile/lib/features/signal_bar/AGENTS.md, tyne-mobile/lib/features/signal_bar/presentation/signal_bar_strip.dart -->

- **Web and desktop:** click the signal. Click it again to switch yours off.
- **Android and iOS:** tap the signal. Tap it again to switch yours off.

Clicking a signal someone else has on adds yours; it does not turn theirs off.

To switch a signal on in a community channel you need the **Send messages** permission there, and
you must not be timed out. Without it, the bar still shows but clicking does nothing. In a DM you
can always switch signals.

### See who has a signal on

- **Web and desktop:** hover the signal.
- **Android and iOS:** long-press the signal. A sheet lists everyone who has it on.

## Signals and personas

<!-- checked: fluxer_app/src/features/signal_bar/AGENTS.md, tyne-mobile/lib/features/signal_bar/AGENTS.md, fluxer_api/src/api/signal_bar/AGENTS.md, fluxer_app/src/features/persona/components/PersonaComposerPill.tsx -->

A signal goes on as whoever you are writing as in that conversation: your account, or the persona
shown on the persona button in the message box (or named by a tag you are typing). See
[Personas](personas.md).

Your signals follow you in that conversation. When you switch persona there, by typing as another
persona, picking one in the persona button or sending a message as one, your signals in that
conversation move to that persona. They do not move:

- in other conversations;
- because you opened the conversation, or changed your persona on another device;
- while you are only halfway through typing a persona's tag.

A private persona's name and avatar show on its signals, as they do on its messages.

A signal keeps the name and avatar it was switched on with. If you rename yourself or a persona,
switch the signal off and on again to show the new name.

## How long a signal stays on

<!-- checked: fluxer_api/src/api/signal_bar/AGENTS.md, fluxer_api/src/api/signal_bar/SignalBarService.ts, fluxer_api/src/api/infrastructure/GatewayService.ts -->

A signal stays on while you are online, and for **12 hours after you go offline**. After that, all
your signals go off by themselves. Coming back online within the 12 hours keeps them on.

"Online" here means any Tyne app of yours is connected, whatever status you show: appearing
**Invisible** keeps your signals on. The 12 hours start once every app of yours has closed or lost
its connection.

A signal also goes off when:

- you switch it off, or turn all yours off (see [Signals everywhere](#set-a-signal-everywhere-turn-all-off-and-restore));
- a manager turns yours off, or resets the signal for everyone;
- the channel's or DM's bar is switched off;
- the signal is removed from the bar.

## Switch the bar on in a community or DM

<!-- checked: fluxer_app/src/features/signal_bar/components/GuildSignalBarTab.tsx, fluxer_app/src/features/signal_bar/components/SignalBarChannelTree.tsx, fluxer_app/src/features/user/components/settings_utils/GuildSettingsConstants.ts, fluxer_app/src/features/signal_bar/components/SignalBarDMMenuItem.tsx, tyne-mobile/lib/features/signal_bar/presentation/signal_bar_dm_menu_item.dart, tyne-mobile/lib/features/signal_bar/AGENTS.md, fluxer_api/src/api/signal_bar/AGENTS.md -->

### In a community (web and desktop only)

You need the **Manage community** permission.

1. Open **Community settings**.
2. Under **Message Tools**, open **Signal Bar**.
3. Under **Where the signal bar appears**, tick the channels that should have the bar.

Ticking a category or the whole community also covers channels created there later. Only text and
announcement channels can be ticked. Each tick is saved at once.

Unticking a channel switches the bar off there and turns off every signal that was on in it.

The **Signal Bar** tab only appears if your instance has a signal bar.

### In a DM or group DM

Anyone in the conversation can switch the bar on or off:

- **Web and desktop:** right-click the DM in your DM list and choose **Turn on signal bar** (or
  **Turn off signal bar**).
- **Android and iOS:** long-press the DM in your DM list, or open the DM's details from its header
  and tap **More**, then **Turn on signal bar** (or **Turn off signal bar**).

Switching the bar off in a DM turns off every signal that was on in it. The system DM, where nobody
writes, has no signal bar.

## Collapse the bar

<!-- checked: fluxer_app/src/features/signal_bar/components/SignalBar.tsx, fluxer_app/src/features/signal_bar/AGENTS.md, tyne-mobile/lib/features/signal_bar/AGENTS.md -->

At the end of the bar is a caret. Click it (**Hide signal bar**) to collapse the bar: only signals
that someone has on stay, and with none on, only the caret is left. Click it again
(**Show signal bar**) to see every signal.

The caret is one setting for every conversation. It is remembered for your account on that device
only, so your other devices keep their own.

## Set a signal everywhere, turn all off, and restore

<!-- checked: fluxer_app/src/features/signal_bar/components/SignalsEverywhereButton.tsx, fluxer_app/src/features/signal_bar/components/SignalsEverywherePanel.tsx, fluxer_app/src/features/signal_bar/components/SignalsRestoreModal.tsx, fluxer_app/src/features/signal_bar/components/UserAreaSignalsRow.tsx, fluxer_api/src/api/signal_bar/AGENTS.md, tyne-mobile/lib/features/signal_bar/AGENTS.md, tyne-mobile/lib/features/signal_bar/presentation/signals_profile_row.dart, tyne-mobile/lib/features/profile/presentation/sheets/profile_tab_menu_sheet.dart -->

Next to the caret is a globe. Its number counts the conversations where you have a signal on
(grey at 0). Hover it on the web to read "Your signals everywhere · N chats".

### Open the signals panel

- Click (tap) the globe on any signal bar.
- **Web and desktop:** or click your avatar at the bottom left, then **Signals**.
- **Android and iOS:** or open the **You** tab and tap **Signals** under **Personas (N)**, or
  long-press the **You** tab and tap **Signals**.

**Signals** in your profile shows only while you have a signal on somewhere, or have something to
restore.

### What the panel does

- **Set everywhere (N chats)**: tiles for the signals that can be set everywhere. Click one to
  switch that signal on in every conversation listed below, and switch your other signals off
  there. It changes only the listed conversations, where you already have a signal on; it does not
  switch the signal on anywhere else. Each conversation keeps the persona of your newest signal
  there. The tiles are greyed out while no conversation is listed.
- **Turn all off**: switches off every signal you have on, everywhere.
- **Restore…**: puts back what you had on before your last change everywhere (see below).
- The list: every conversation where you have a signal on, newest first, with your signals in it.
  Click a row to open the conversation. Right-click it (long-press on phones) and choose
  **Turn off signals** to switch off yours in that conversation only.

Only the signals the bar's managers allowed (ticked **Can be set everywhere at once**) appear as
tiles.

### Undo a change everywhere

Click **Restore…**. The **Restore your signals?** dialog says what your last change was and when,
and shows each conversation's signals **Now** and **After**. Click **Restore** to put them back.

- Conversations where you can no longer post are left out, and the dialog lists them.
- Restoring is itself a change you can restore: doing it twice swaps back.
- If there is nothing to put back, it says **There is nothing to restore.**

## Turn someone's signal off, or reset a signal (managers)

<!-- checked: fluxer_app/src/features/signal_bar/components/SignalContextMenu.tsx, fluxer_app/src/features/signal_bar/components/SignalBar.tsx, fluxer_api/src/api/signal_bar/AGENTS.md, tyne-mobile/lib/features/signal_bar/AGENTS.md, tyne-mobile/lib/features/signal_bar/presentation/signal_bar_strip.dart -->

Who counts as a manager here:

- in a community: people with **Manage community**;
- in a one-to-one DM: both people;
- in a group DM: its owner.

To turn off one person's signal, or reset a signal for everyone:

- **Web and desktop:** right-click the signal. Choose **Turn off** followed by the person's name,
  or **Reset signal for everyone**. The menu opens only for managers.
- **Android and iOS:** long-press the signal. Managers get a turn-off option on each person and
  **Reset signal for everyone**.

## Edit the bar itself (home community managers, web only)

<!-- checked: fluxer_app/src/features/signal_bar/components/SignalBarEditor.tsx, fluxer_app/src/features/signal_bar/AGENTS.md, fluxer_api/src/api/signal_bar/AGENTS.md -->

The signals themselves are edited by people with **Manage community** in the community your
instance's admins chose for the bar. In that community only, **Community settings** › **Signal Bar**
also shows the **Signal Bar** editor:

- **Add signal**: pick an emoji. The bar holds up to 50 signals.
- Type a label (up to 32 characters); it saves when you leave the field.
- Tick **Can be set everywhere at once** to offer the signal in the signals panel.
- Drag to reorder, or remove a signal. Removing one turns it off for everyone.

Every change applies to every community and DM on the instance at once. These managers can also
drag signals to reorder them on any signal bar.

## Why don't I see the signal bar?

<!-- checked: fluxer_app/src/features/signal_bar/AGENTS.md, fluxer_api/src/api/signal_bar/AGENTS.md, tyne-mobile/lib/features/signal_bar/AGENTS.md, fluxer_app/src/features/signal_bar/components/SignalBar.tsx -->

- **It is not switched on in this channel or DM.** See [Switch the bar on](#switch-the-bar-on-in-a-community-or-dm).
- **You are in a thread or a forum post.** The signal bar is not available there.
- **It is collapsed** and nobody has a signal on: only the caret shows. Click the caret.
- **Your instance has no signal bar**, or the bar has no signals yet.
- **On a phone, you are editing a message.** The bar comes back when you finish.
- **On a phone, there is no message box**, for example because you can't post in that channel or
  you blocked the person in a DM. On the web the bar still shows above such notices.
- **Voice channels** cannot be ticked in the community's settings.

### I click a signal and nothing happens

- In a community channel you need **Send messages** there, and you must not be timed out.
- Lighting a signal can take a moment: it shows lit once the server confirms it.

### A signal shows an old name or avatar

A signal keeps the name and avatar it was switched on with. Switch it off and on again.

### Signals don't update in a big community

In very large communities, Tyne does not send every live update to everyone, so a signal may look
out of date. Open the channel again to refresh it.

<!-- checked: fluxer_api/src/api/signal_bar/AGENTS.md ("Passive sessions (in communities over 250
members) miss the two channel events", tyne-chat/tyne#313); tyne-mobile/lib/features/signal_bar/AGENTS.md
(a chat entered again after 10 s is asked for again) -->

## How the web and phone apps differ

<!-- checked: fluxer_api/src/api/signal_bar/AGENTS.md ("Where the clients differ today"), tyne-mobile/lib/features/signal_bar/AGENTS.md -->

| | Web and desktop | Android and iOS |
|---|---|---|
| Where the bar shows | Above every message box, and above notices that replace it | Above the open conversation's message box, not while editing a message, and not where a notice replaces the message box |
| See who has a signal on | Hover | Long-press |
| Turn someone off, reset (managers) | Right-click | Long-press |
| Switch the bar on in a DM | Right-click the DM | Long-press the DM, or **More** in its details |
| Switch the bar on in community channels | Yes | No |
| Edit the bar's signals | Yes (home community managers) | No |
| Signals panel (globe) | Yes; also **Signals** in your profile popout | Yes; also **Signals** on your profile and in the **You** menu |

On phones, managers' options can show in a group DM for people who are not its owner. Their changes
are refused, and the signal comes back after a moment.

<!-- checked: tyne-mobile/lib/features/signal_bar/AGENTS.md, "Known gaps" (tyne-chat/tyne#312) -->
