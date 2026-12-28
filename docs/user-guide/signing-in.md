# Signing in and account security

How to sign in on each app, use passkeys and two-factor authentication, manage the devices signed
in to your account, and get back in when something goes wrong.

<!-- checked: fluxer_app/src/features/auth/components/pages/LoginPage.tsx, fluxer_app/src/features/auth/flow/AuthLoginLayout.tsx, fluxer_app/src/features/auth/flow/auth_login_core/AuthLoginCredentialStepPanel.tsx, fluxer_app/src/features/auth/flow/identifier_first/AuthIdentifierFirstStep.tsx, fluxer_app/src/features/auth/flow/identifier_first/AuthIdentifierEmailStep.tsx, fluxer_app/src/features/auth/flow/identifier_first/AuthIdentifierPasswordStep.tsx, fluxer_app/src/features/auth/flow/identifier_first/AuthIdentifierCodeStep.tsx, fluxer_app/src/features/auth/flow/identifier_first/AuthIdentifierOtherWaysStep.tsx, fluxer_app/src/features/auth/flow/OtherDeviceSignInStep.tsx, fluxer_app/src/features/auth/AuthMessageDescriptors.ts -->
## Sign in on the web

1. Open https://temple.hypersystem.xyz. The page says **Sign in**.
2. Enter your **Email** and click **Next**.
3. On **Welcome back**, enter your **Password** and click **Sign in**. If your account signs in with
   emailed codes instead, the page says **Check your email**: enter the 6-digit code from the email.
   If it doesn't arrive, check your spam folder, or click **send a new code** under the boxes.

To use another account, click your email above the password field.

**Other ways to sign in**, on the first step, opens **Choose how to sign in**:

- **Sign in with a passkey** (see [Passkeys](#passkeys)).
- **Use another device:** the page shows a code. On a phone or computer where you're already signed
  in to Tyne, open the address the page shows, enter the code and approve the sign-in.

Other Tyne servers may ask for the email and the password on one page.

If your account uses two-factor authentication, a **Two-step verification** step follows (see
[Sign in with two-factor authentication](#sign-in-with-two-factor-authentication)).

<!-- checked: fluxer_desktop/src/common/Constants.ts, fluxer_app/src/features/auth/flow/AuthFooter.tsx, fluxer_app/src/features/auth/flow/AuthLoginLayout.tsx, fluxer_app/src/features/auth/PasskeyAvailability.ts, fluxer_app/src/features/auth/flow/auth_login_core/AuthLoginBrowserStep.tsx, fluxer_app/src/features/auth/flow/HandoffApprovalFlow.tsx, fluxer_app/src/features/auth/flow/browser_handoff/BrowserHandoffDescriptors.ts -->
## Sign in on the desktop app

The desktop app signs in to Tyne's server; its address is shown in small text at the bottom of the
window (**Server: temple.hypersystem.xyz**). You have two ways in:

- **With your email,** as on the web.
- **With your browser:** click **Other ways to sign in**, then **Sign in with your browser**. The app
  opens your web browser. Sign in there if you need to, and click **Approve** on **Approve
  sign-in?**; then go back to the app, which finishes by itself. If the link opens a different app,
  select **Signing in on another device?** and type the code the app shows into your browser instead.
  The code expires after a short time; the app shows how long is left.

The desktop app does not show **Sign in with a passkey** for Tyne. To sign in with a passkey, use
**Sign in with your browser** and use the passkey in the browser.

If the browser step fails, the app says why, for example **The sign-in request expired before your
browser approved it.** or **The sign-in was cancelled in your browser.** Select **Try again** or
**Open browser again**.

<!-- checked: tyne-mobile: lib/features/auth/presentation/widgets/login_form.dart, tyne-mobile: lib/features/auth/data/browser_sign_in_service.dart, tyne-mobile: lib/core/instance/instance_endpoint_normalizer.dart, tyne-mobile: lib/features/auth/presentation/mfa_screen.dart -->
## Sign in on Android and iPhone

1. Open the app. The screen says **Sign in to Tyne**.
2. Enter your **Email** and **Password**, then tap **Log in**.

Passkeys differ between the two:

- **Android:** tap **Log in with a passkey** under the form.
- **iPhone and iPad:** the app can't use Tyne's passkeys directly. Tap **Sign in with your
  browser**; as the app says, **To use a passkey on this instance, sign in with your browser.**

<!-- checked: fluxer_api/src/api/auth/AuthLogin.ts, fluxer_app/src/features/auth/flow/IpAuthorizationScreen.tsx, tyne-mobile: lib/features/auth/presentation/widgets/ip_authorization_screen.dart -->
## "Check your email" when signing in from a new place

If your account has no two-factor authentication and you sign in with your password from a network
Tyne hasn't seen for your account, Tyne may email you a link to approve the sign-in. The app says
**Check your email**. Open the link in the email; the app continues by itself.

- The link works for 15 minutes. If it expired, sign in again.
- If it doesn't arrive, check your spam folder, or click **send the email again** (on a phone,
  **Resend email**).
- With two-factor authentication turned on, Tyne doesn't ask for this.


<!-- checked: fluxer_app/src/features/user/components/modals/tabs/account_security_tab/SecurityTab.tsx, fluxer_app/src/features/auth/components/modals/PasskeyNameModal.tsx, fluxer_app/src/features/auth/utils/PasskeyErrorMessages.ts, fluxer_app/src/features/auth/flow/identifier_first/usePasskeyAutofill.ts, tyne-mobile: lib/features/settings/presentation/widgets/user_security_login.dart, tyne-mobile: lib/core/providers/instance/active_instance_provider.dart -->
## Passkeys

A passkey lets you sign in with your fingerprint, face, screen lock or a security key instead of a
password. It is stored on your device, in your password manager or on a security key.

### Add a passkey

You need to confirm your email first. You can have up to 10 passkeys.

**Web browser:**

1. Open **User Settings** > **Account**, and find **Passkeys** under **Security**.
2. Click **Add passkey**. Tyne asks you to confirm it's you (see
   [Why Tyne asks you to confirm it's you](#why-tyne-asks-you-to-confirm-its-you)).
3. Follow your browser's or password manager's prompt.
4. Give the passkey a name (for example "YubiKey" or "work computer") and click **Save**.

**Android:** open **Security & login** in the settings list, and under **Passkeys** tap **Add
passkey**.

**iPhone and iPad:** the **Passkeys** section is not shown. Add passkeys on the web instead.

**Desktop app:** the same **Passkeys** section is in **User Settings** > **Account**, but passkeys
don't reliably work inside the desktop app. Add them in a web browser, and sign in to the desktop
app with **Sign in with your browser** to use one.


### Sign in with a passkey

- **Web:** click **Other ways to sign in**, then **Sign in with a passkey**. In some browsers, your
  passkey is also offered when you click the **Email** field.
- **Android:** tap **Log in with a passkey**.
- **Desktop app and iPhone:** use **Sign in with your browser**.

### Rename or delete a passkey

In the **Passkeys** section, each passkey shows when it was added and last used. Use **Rename** or
**Delete** next to it.

### Use a passkey as your second factor

Turn on **Require a passkey as your second factor** in the **Passkeys** section. Then Tyne asks for a
passkey after your password when you sign in. When you turn it on, Tyne makes a new set of backup
codes and shows it once: save it somewhere safe. Any backup codes you had before stop working.

If passkeys are your only second factor, deleting your last passkey turns off two-factor
authentication, and your current backup codes stop working. The app warns you before it does.

<!-- checked: fluxer_app/src/features/user/components/modals/tabs/account_security_tab/SecurityTab.tsx, fluxer_app/src/features/auth/components/modals/MfaTotpEnableModal.tsx, fluxer_app/src/features/auth/components/modals/MfaTotpDisableModal.tsx, fluxer_app/src/features/auth/components/modals/BackupCodesModal.tsx, fluxer_app/src/features/auth/components/modals/BackupCodesRegenerateModal.tsx, fluxer_app/src/features/auth/flow/MfaScreen.tsx, fluxer_api/src/api/auth/AuthUtility.ts, fluxer_api/src/api/auth/ForkBackupCodes.ts, fluxer_api/src/api/auth/AuthMfa.ts, tyne-mobile: lib/features/settings/presentation/widgets/user_security_login.dart, tyne-mobile: lib/features/settings/presentation/sheets/backup_codes_regenerate_fork.dart, tyne-mobile: lib/features/auth/presentation/mfa_screen.dart -->
## Two-factor authentication

Two-factor authentication asks for a second step after your password: a code from an authenticator
app, or a passkey or security key. You need to confirm your email before you can turn it on.

### Turn on two-factor authentication with an authenticator app

1. **Web or desktop:** open **User Settings** > **Account**, find **Two-factor authentication**
   under **Security**, and click **Set up** next to **Authenticator app**.
   **Android or iPhone:** open **Security & login**, and under **Two-factor authentication** tap
   **Enable** next to **Authenticator app**.
2. Confirm it's you, if asked.
3. Scan the QR code with your authenticator app, or copy the **Setup key** into it.
4. Enter the 6-digit code from the app.
5. Tyne shows your backup codes. Save them now, so you don't get locked out.

### Backup codes

You get 10 backup codes. Each one signs you in once when you can't use your authenticator app or
passkey.

Tyne shows your codes only once, when it makes them, so save them then: Tyne keeps only a scrambled
copy it can check a code against, and can't show them again. If you lose them, or want a fresh set,
click **Generate new codes** next to **Backup codes** (on a phone too) and confirm it's you. Tyne
shows the new set, and the old codes stop working. Turning on an authenticator app or **Require a
passkey as your second factor** also makes a new set.

### Sign in with two-factor authentication

On the web and in the desktop app, the **Two-step verification** step follows your password. Enter
the 6-digit code from your authenticator app, or click **Use security key** if that is what it asks
for. **Try another way** opens **Choose how to verify**, with the other ways your account has:
**Authenticator app**, **Security key or passkey** and **Backup code**.

On Android and iPhone, **Try another method** lets you switch between **Authenticator app** and
**Security key / passkey**, and **Use a backup code** lets you type a backup code. The iPhone app
can't use Tyne's passkeys: if a passkey is your only second factor, it offers **Sign in with your
browser** instead.

### Turn off two-factor authentication

Click **Turn off** next to **Authenticator app** (on a phone, **Disable**), then enter a code from
your authenticator app or a backup code. Turning off **Require a passkey as your second factor** works
the same way.

<!-- checked: fluxer_app/src/features/auth/components/modals/SudoVerificationModal.tsx, fluxer_api/src/api/auth/services/SudoVerificationService.ts, fluxer_api/src/api/auth/services/SudoModeService.ts, fluxer_api/src/api/auth/services/SudoMethods.ts, fluxer_api/src/api/user/controllers/UserAuthController.ts, fluxer_api/src/api/user/controllers/UserAccountController.ts, fluxer_api/src/api/auth/AuthController.ts, tyne-mobile: lib/core/api/sudo_dialog.dart -->
## Why Tyne asks you to confirm it's you

For sensitive actions, Tyne asks you to prove it's you again, even though you are signed in. The
web and desktop app show **Verify it's you** ("For your security, please confirm it's you to
continue."); the phone apps show **Verify your identity**.

You confirm with:

- your **Password**, if your account has no two-factor authentication;
- otherwise your authenticator code, a backup code, or **Continue with passkey**;
- **Email me a code**, if your account has no password and no second factor.

Tyne asks for this when you, for example:

- turn two-factor authentication on or off, generate new backup codes, add or delete passkeys;
- change your email or password;
- sign out other devices;
- disable or delete your account, or delete your messages;
- delete a community or transfer its ownership.

After you confirm with a second factor or passkey, Tyne doesn't ask again for about 5 minutes.

If the dialog says **No verification methods available**, your account needs a second factor that
this device can't use. Sign in on a device that has your authenticator app or security key.

<!-- checked: fluxer_app/src/features/user/components/modals/tabs/DevicesTab.tsx, fluxer_app/src/features/user/components/modals/tabs/account_security_tab/SecurityTab.tsx, fluxer_app/src/features/auth/components/modals/DeviceRevokeModal.tsx, fluxer_api/src/api/auth/AuthSessionRevocation.ts, fluxer_app/src/features/app/components/dialogs/components/DesktopSettingsView.tsx, tyne-mobile: lib/features/settings/presentation/widgets/user_linked_devices.dart, tyne-mobile: lib/features/settings/presentation/user_settings_nav.dart -->
## Devices and sessions

### See where you are signed in

- **Web and desktop:** open **User Settings** > **Account**. Under **Security**, find **Apps and
  devices** and click **Manage** next to **Devices**.
- **Android and iPhone:** open **Linked devices** in the settings list (**My devices**).

The list shows your **Current device** and your **Other devices**. **View details** shows the
device, client, location, IP address and when it was last used.

### Sign out other devices

- To sign out some devices, select them and choose **Sign out 1 device** (or **Sign out N
  devices**). On the web, the button next to each other device (**Revoke device**) signs out just
  that one.
- To sign out everywhere except here, choose **Sign out all other devices**.

Tyne asks you to confirm it's you first. The devices you sign out have to sign in again.

### Sign out of this device

At the bottom of the settings list, choose **Sign out**.

<!-- checked: fluxer_app/src/features/auth/flow/ForgotPasswordForm.tsx, fluxer_app/src/features/auth/components/pages/ResetPasswordPage.tsx, fluxer_api/src/api/auth/AuthPassword.ts, fluxer_app/src/features/user/components/modals/EmailChangeModal.tsx, fluxer_app/src/features/user/components/modals/PasswordChangeModal.tsx, fluxer_api/src/api/user/controllers/UserAccountController.ts, fluxer_api/src/api/auth/AuthEmailRevert.ts, fluxer_app/src/features/auth/components/pages/EmailRevertPage.tsx, fluxer_api/src/api/auth/AuthUtility.ts, fluxer_app/src/features/auth/components/modals/AccountDisableModal.tsx, tyne-mobile: lib/features/auth/presentation/widgets/forgot_password_screen.dart -->
## Forgot your password

1. **Web or desktop:** enter your email, click **Next**, then **Forgot password?**
   **Android or iPhone:** tap **Forgot your password?** on the sign-in screen.
2. Enter your email and choose **Send link** (on a phone, **Send reset link**).
3. Open the link in the email. It works for 1 hour; if it expired, ask for a new one.
4. Choose a new password.

Resetting your password signs you out on all your devices.

## Change your email address

1. Open **User Settings** > **Account** (on a phone, **Security & login**) and choose **Change
   email** under **Sign-in details**.
2. Tyne sends a code to your current email; enter it.
3. Enter your new email and choose **Send code**, then enter the code sent to the new address.

Tyne also emails your old address about the change. If you didn't make it, use the link in that
email (**Secure your account**): it restores your previous email, signs out old sessions, turns off
two-factor authentication and lets you set a new password.

## Change your password

1. Open **User Settings** > **Account** (on a phone, **Security & login**) and choose **Change
   password**.
2. Tyne emails you a verification code; enter it.
3. Choose your new password.

Changing your password signs you out on your other devices. You stay signed in where you made the
change.

## Locked out of your account

- **Lost your authenticator app or passkey:** sign in with your password and one of your backup
  codes.
- **Lost your backup codes too:** you can't get back in by yourself. Ask Tyne's admins for help,
  for example in the Technical Support channel. Never post codes or passwords there.
- **Someone changed your email:** use the link Tyne sent to your old address (see [Change your
  email address](#change-your-email-address)).
- **You disabled your account:** sign in again to turn it back on.
- **You asked to delete your account:** signing in again within the 14 days cancels the deletion.

<!-- checked: fluxer_app/src/features/app/components/alerts/CommonErrorModalDescriptors.ts, fluxer_app/src/features/auth/hooks/useVerifyEmailAction.tsx, fluxer_app/src/features/auth/altcha/CaptchaInterceptor.ts, fluxer_app/src/features/auth/utils/PasskeyErrorMessages.ts, fluxer_app/src/features/auth/PasskeyAvailability.ts, fluxer_app/src/features/user/components/modals/tabs/account_security_tab/SecurityTab.tsx, tyne-mobile: lib/features/auth/providers/login_error_l10n.dart, tyne-mobile: lib/core/instance/instance_endpoint_normalizer.dart -->
## Common problems

### I was signed out unexpectedly

Sign in again. Tyne signs you out on a device when:

- you, or someone with your account, chose **Sign out all other devices** or signed that device out;
- the password was reset or changed on another device;
- the account was secured with the link from an email-change warning;
- the account was disabled.

Check **Devices** for devices you don't recognise, and change your password if you see any. If it
keeps happening and none of these apply, report it in the Technical Support channel with the time and
the app you use.

### "You're going too fast" or "too many requests"

Tyne limits how often you can do some things. Wait a moment and try again. Messages you may see:

- **You're going too fast** / **Please wait a moment and try again.**
- **You're being rate limited. Wait (time) before trying again.**
- **You've requested too many verification emails. Please wait a moment and try again.**

Slowmode is different: it is a channel setting, and the app tells you how long to wait before your
next message.

### The sign-up or sign-in check is slow ("Still working on it…")

Your device is solving the automatic check that replaces a captcha. Leave the page open and wait. If
it keeps failing, try the other app (web, desktop or phone).

### The email didn't arrive

Check your spam folder. Send it again once (**send the email again**, **send a new code** or **Resend
email**); if you ask too often, Tyne makes you wait.

### No "Sign in with a passkey" button

- **Desktop app and iPhone:** this is expected. Use **Sign in with your browser**.
- **Web:** it is under **Other ways to sign in**. If it isn't there either, your browser can't use
  passkeys: update it or try another browser.
- **Add passkey is greyed out:** confirm your email first, or you already have 10 passkeys.

### Signing in with a passkey fails

- **No passkeys found for this app** (Android): this device or password manager has no Tyne passkey.
  Sign in with your password, or use the password manager where you saved it.
- **This device has no passkey for this account**: use the device or password manager where you saved
  the passkey.
- **The passkey prompt was cancelled, timed out or was blocked by your browser.** Try again and
  finish the prompt.
- **This device or security key already has a passkey for your account.** You don't need to add it
  again.
- If a password manager app on Android says it has no sign-in for Tyne ("No available sign-in"),
  power saving may be stopping it from using the network while it isn't on screen. Samsung's
  **Power saving** mode has done this to Proton Pass. Turn power saving off, restart the password
  manager, and try again. Hardware security keys aren't affected.
