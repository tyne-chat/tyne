# Tyne user guide

How to use Tyne: the web app at https://temple.hypersystem.xyz, the desktop app, and the Android and
iOS apps. Each page names the buttons and menus as the apps show them, says where the web or desktop
app and the phone apps differ, and ends with common problems and their fixes.

Questions this guide doesn't answer: ask in the Technical Support channel, where the support bot and
other members can help, or open an issue at https://github.com/tyne-chat/tyne/issues. Security
problems go to security@tyne.chat, never to a public channel.

## Pages

| Page | What it covers |
| --- | --- |
| [Getting started](getting-started.md) | What Tyne is, where to use it, creating an account, joining a community, first steps |
| [Signing in](signing-in.md) | Signing in, passkeys, two-factor authentication, devices and sessions, a forgotten password |
| [Navigating](navigating.md) | Where everything is on web, desktop and phones; keyboard shortcuts |
| [Messaging](messaging.md) | The message box, formatting, uploads, replies, reactions, editing, threads, search, DMs and friends |
| [Personas](personas.md) | Writing as more than one identity: creating, choosing, visibility, groups, importing and exporting |
| [Signals](signals.md) | The signal bar above the message box: switching signals on and off, and why it may not show |
| [Communities](communities.md) | Joining and creating communities, channels, roles and permissions, moderation |
| [Calls and notifications](calls-and-notifications.md) | Voice and video, screen sharing, notification settings, push on phones |
| [Settings](settings.md) | A tour of User Settings on web, desktop and phones |
| [The apps](apps.md) | Getting and updating the web, desktop, Android and iOS apps |
| [Troubleshooting](troubleshooting.md) | Common problems across the apps, and how to report a bug |

## About this instance

Tyne is a fork of Fluxer, and each Tyne server ("instance") sets some things for itself: its name,
upload sizes, message length, who may create communities. This guide describes
temple.hypersystem.xyz, which shows its own name, HyperSystem.xyz, in places, and gives that
instance's values where they matter. An instance publishes its current limits at
`/.well-known/fluxer`.

## Keeping it current

This guide lives in the repository next to the code. A change to something a page describes (a
label, a menu path, a limit, a behaviour) updates the page in the same commit. Each section starts
with an HTML comment, `<!-- checked: … -->`, naming the files it was checked against.
