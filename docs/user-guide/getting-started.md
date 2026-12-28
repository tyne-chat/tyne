# Getting started with Tyne

This page covers what Tyne is, where to use it, how to create an account, how to join a community,
and where to get help.

<!-- checked: .github/README.md -->
## What is Tyne?

Tyne is a chat app for friends and communities, with text channels, direct messages, voice and
video calls. It is based on Fluxer, and adds features of its own. The two largest are:

- **Personas:** several identities under one account, each with its own name, avatar, banner,
  colour and tags. You can send messages, react and be mentioned as a persona. They are made for
  plural systems and anyone who writes as more than one person.
- **Signals:** a row of emoji above the message box that people switch on and off to show how they
  are or what they are up to, as themselves or as a persona. Each community chooses its signals and
  the channels that show them.

Tyne is an independent project. Some screens, especially in the mobile apps, still say "Fluxer",
the app Tyne is based on.

<!-- checked: fluxer_app/src/features/app_download/utils/AppDownloadPlatform.ts, fluxer_app/src/features/app_download/components/AppDownloadPage.tsx, fluxer_app/src/features/app_download/components/GetAppPanel.tsx, fluxer_app/src/features/app/components/layout/sidebar_nav/DownloadButton.tsx, fluxer_desktop/src/common/Constants.ts, tyne-mobile: lib/core/instance/instance_constants.dart, tyne-mobile: lib/core/updater/app_update_service.dart -->
## Where can I use Tyne?

| Where | How to get it |
|---|---|
| Web browser | Open https://temple.hypersystem.xyz |
| Windows (10 or 11) | Desktop app, from the download page |
| Mac (Apple silicon, M1 or newer) | Desktop app, from the download page |
| Linux | Desktop app as `.deb`, `.rpm` or AppImage, from the download page |
| Android phones and tablets | Android app (an APK file), from the download page |
| iPhone and iPad (iOS 16 or newer) | Through Apple's TestFlight app, from the download page |

The download page is https://temple.hypersystem.xyz/download. It offers the app for the device you
open it on first, with install steps, and lists **All platforms**. You can also reach it from:

- the **Get the Tyne app** panel on the sign-in page;
- the **Download desktop app** button in the community list of the web app.

All the apps connect to Tyne's server (temple.hypersystem.xyz) by default, so you sign in with the
same account everywhere. [The apps](apps.md) covers installing and updating each app in more detail.

### Installing the desktop app

- **Windows:** the installer is not code-signed, so Windows may show **Windows protected your PC**.
  Click **More info**, then **Run anyway**. Tyne opens by itself when it is installed.
- **Mac:** open the file you downloaded and drag Tyne into Applications. The first time you open it,
  macOS asks whether to open an app downloaded from the internet. Click **Open**.
- **Linux:** install the `.deb` or `.rpm` package, or make the AppImage executable and run it.

### Installing the Android app

Open the APK file you downloaded. If your phone asks, allow installs from that source, then tap
**Install**. To update later, open the settings list in the app and tap **Check for updates** at the
bottom.

### Installing on iPhone or iPad

Install Apple's TestFlight app from the App Store, then open the download page on your iPhone and
tap **Get Tyne in TestFlight**.

<!-- checked: fluxer_app/src/features/auth/components/pages/RegisterPage.tsx, fluxer_app/src/features/auth/flow/AuthRegisterFormCore.tsx, fluxer_app/src/features/auth/flow/RegisterFormFields.ts, fluxer_app/src/features/auth/flow/AuthLoginLayout.tsx, fluxer_app/src/features/auth/flow/SignUpProfileCopy.ts, fluxer_app/src/features/auth/flow/identifier_first/AuthIdentifierFirstStep.tsx, fluxer_app/src/features/auth/flow/identifier_first/AuthIdentifierConfirmNewStep.tsx, fluxer_app/src/features/auth/flow/identifier_first/IdentifierFirstState.ts, fluxer_app/src/features/auth/flow/identifier_first/AuthIdentifierProfileStep.tsx, fluxer_app/src/features/auth/flow/identifier_first/AuthIdentifierCodeStep.tsx, fluxer_app/src/features/auth/flow/RegistrationLegalNotice.tsx, fluxer_common/js/fluxer-schema/src/domains/auth/AuthSchemas.ts, tyne-mobile: lib/features/auth/presentation/widgets/register_screen.dart, tyne-mobile: lib/features/auth/presentation/widgets/login_form.dart -->
## Create an account

You need an email address.

### On the web or in the desktop app

1. On the **Sign in** page, enter your email and click **Next**.
2. If no account uses that email, the page asks **Create a HyperSystem.xyz account?** (other servers
   show their own name). Check the address and click **Create account**.
3. What comes next depends on the server's settings:
   - **Create a password:** choose one and click **Create account**.
   - Or **Choose your name:** pick a display name and a username and click **Next**, then enter the
     6-digit code Tyne emailed you on **Check your email** and click **Create account**. An account
     made this way signs in with emailed codes; you can set a password later in **User Settings** >
     **Account**.

If the server publishes terms of service, the notice above the last button says that creating the
account accepts them.

Other Tyne servers may ask for the email and password on one page. There, click **Other ways to sign
in**, then **Create account**. The **Create an account** pages ask for these, one after another:

| Field | Notes |
|---|---|
| **Email** | Required. |
| **Display name (optional)** | The name people see. You can change it later. |
| **Username** | Only letters, numbers and underscores, up to 32 characters. |
| **Password** | Required. |

Depending on the server's settings, Tyne either adds a number (a tag) after your username, so it
does not have to be unique, or asks for a username nobody else has. On temple.hypersystem.xyz a
number is added, so your username looks like `name#1234`, and people add you as a friend with the
whole thing.

### On Android or iPhone

On the sign-in screen (**Sign in to Tyne**), tap **Create an account**. The form has the same
fields. If it shows an **I agree** box (to the terms of service, the privacy policy or the server's
rules), tick it before you tap **Create account**.

### If registration is closed

- **Registration is currently closed.** or **New sign-ups are closed.** The server is not taking new
  accounts. Ask an admin for a registration link if the message says so.
- **Your account is waiting for approval**, or **Your account request is pending approval.** Wait
  for an admin to approve your account, then sign in.

<!-- checked: fluxer_app/src/features/auth/altcha/CaptchaInterceptor.ts, fluxer_common/js/fluxer-constants/src/CaptchaConstants.ts, tyne-mobile: lib/core/api/captcha_interceptor.dart -->
### Is there a captcha?

There is no picture puzzle. When the server asks for a check, your device solves it by itself in the
background before signing up or signing in. If it takes more than a couple of seconds, you see
**Still working on it…**. Wait for it to finish; you don't need to do anything.

temple.hypersystem.xyz uses this check.

<!-- checked: fluxer_api/src/api/auth/AuthRegistration.ts, fluxer_common/js/fluxer-constants/src/RegionalMinimumAge.ts, fluxer_api/src/api/instance/InstanceController.ts, fluxer_app/src/features/auth/flow/DateOfBirthRules.ts, fluxer_app/src/features/auth/flow/BirthdayFields.tsx, fluxer_app/src/features/auth/components/date_of_birth/DateOfBirthGate.tsx, fluxer_app/src/features/auth/components/AgeBlockedNotice.tsx, tyne-mobile: lib/features/auth/presentation/widgets/register_screen.dart -->
### Date of birth and minimum age

Tyne asks for your date of birth only if the server is set up to collect it. temple.hypersystem.xyz
doesn't, so you won't be asked there. On servers that do:

- In the web and desktop app, it is a step of creating the account, titled **When's your birthday?**
  If it was not asked there, the app asks once you are signed in.
- In the Android and iPhone app, it is a **Date of birth** field on the sign-up form.

Your date of birth is not shown to anyone, and you can't change it later, so enter it carefully.
It sets the minimum age for your country and which mature content you can see. The minimum age is
13 in most countries, and 14, 15 or 16 in some (for example 16 in Germany, the Netherlands and
Ireland, 15 in France). If you are too young, Tyne says **You need to be a little older to have an
account.**

<!-- checked: fluxer_app/src/features/app/components/layout/app_layout/nagbars/EmailVerificationNagbar.tsx, fluxer_app/src/features/auth/hooks/useVerifyEmailAction.tsx, fluxer_app/src/features/auth/components/pages/VerifyEmailPage.tsx, fluxer_app/src/features/user/components/modals/tabs/account_security_tab/SecurityTab.tsx, fluxer_api/src/api/auth/AuthRegistration.ts -->
### Confirm your email

Tyne sends a confirmation email when you create your account. Open the link in it.

Until you confirm, a bar at the top of the app says **Hey (your name), please confirm your email
address.** Click **Resend email** there to get a new email. If you ask too often, Tyne says
**You've requested too many verification emails. Please wait a moment and try again.**

Until your email is confirmed:

- you can't turn on two-factor authentication or add a passkey;
- depending on the server's settings, some other actions may be blocked too. The app tells you when,
  for example **Confirm your email to add reactions.**

If the bar says **we can't deliver email to your address**, click **Add a working email** and enter
an address that works.

<!-- checked: fluxer_app/src/features/app/components/layout/sidebar_nav/AddGuildButton.tsx, fluxer_app/src/features/guild/components/modals/add_guild_modal/shared.ts, fluxer_app/src/features/guild/components/modals/add_guild_modal/GuildJoinForm.tsx, fluxer_app/src/features/invite/components/modals/InviteAcceptModal.tsx, fluxer_app/src/features/invite/components/pages/InviteLoginPage.tsx, fluxer_app/src/features/invite/components/pages/InviteRegisterPage.tsx, tyne-mobile: lib/features/guilds/presentation/modals/add_guild_modal.dart, tyne-mobile: android/app/src/main/AndroidManifest.xml -->
## Join a community with an invite

Communities are joined by invite. Someone in the community gives you an invite link.

### Open the invite link

Open the link in your browser. If you are signed in, Tyne shows the community; click **Accept
invite** or **Join**. If you are not signed in yet, the invite page lets you sign in or **Register**
first, and you join the community when you are done.

### Paste the invite into the app

1. In the web or desktop app, click the **+** button in the community list (its tooltip is **Create
   or join a community**, or **Join a community** if you can't create communities).
2. Choose **Join a community**.
3. Paste the link into **Invite link** and click **Join**.

On Android and iPhone, use the same button in the community list: **Add a community** > **Join
community**, then paste the link.

The Android app does not open invite links from the web by itself; links open in your browser.
Copy the link and paste it into **Join community** in the app instead.

### Invite problems

- **Invite not found** / **This invite may have expired or been deleted.** Ask for a new link.
- **Invites paused**: the community has paused invites. Try again later.
- **This community is for adults only.** The community is marked 18+.

<!-- checked: fluxer_app/src/features/app/components/layout/UserArea.tsx, fluxer_app/src/features/app/components/dialogs/components/DesktopSettingsView.tsx, fluxer_app/src/features/user/components/modals/tabs/MyProfileTab.tsx, fluxer_app/src/features/user/components/modals/tabs/my_profile_tab/AvatarUploader.tsx, fluxer_app/src/features/user/components/modals/tabs/my_profile_tab/MyProfileTabUsernameSection.tsx, fluxer_app/src/features/app/components/dialogs/shared/UnsavedChangesBannerContent.tsx, fluxer_app/src/features/user/components/modals/PrivacySetupModal.tsx, tyne-mobile: lib/features/shell/presentation/app_bottom_nav_bar.dart, tyne-mobile: lib/features/profile/presentation/widgets/user_profile_view.dart -->
## First steps: your profile

### Open your settings

- **Web and desktop:** click the gear button (**User settings**) next to your name at the bottom
  left.
- **Android and iPhone:** tap **You** in the bottom bar, then the gear button (**Open settings**).

### Set your display name and avatar

1. In the web or desktop app, open **User Settings** and click your name and avatar at the top of
   the settings list (**Edit your profile**). On a phone, open **Profile** in the settings list.
2. Change **Display name**, click **Change avatar** to upload a picture, and fill in anything else
   you want: banner, **About me**, **Pronouns**, **Accent color**, time zone.
3. Click **Save changes** in the bar that appears at the bottom.

Your display name is what people see. Your username is how they find you; to change it, click
**Change username** in the same place.

Some profile options, such as animated avatars and banners, may not be available on this server;
the app says so next to the option.

### Set up personas

To write as more than one person, open **User Settings** > **Personas**. Personas have their own
name, avatar and tags; [Personas](personas.md) explains how to use them.

### Check who can message you

Tyne asks you to review who can message you. Until you do, a red dot marks **Privacy** in the
settings list. Open it: under **Review who can message you**, click **Review privacy settings**, or
change **Friend requests** and **Direct messages** there yourself. Nothing changes unless you choose
to.

<!-- checked: .github/SECURITY.md, .github/README.md -->
## Getting help

- **How-to questions and problems:** ask in the **🌹 Tyne Technical Support** channel, where the
  support bot (Claude) and other members answer.
- **Bugs and feature requests:** open an issue at https://github.com/tyne-chat/tyne/issues. Issues
  for all the apps (web, desktop, Android, iPhone) go there.
- **Security vulnerabilities:** never post them in a public issue, a community, a direct message or
  a pull request. Email security@tyne.chat with the affected part of Tyne, the impact, how to
  reproduce it and any evidence, and leave out unrelated personal data and passwords.
