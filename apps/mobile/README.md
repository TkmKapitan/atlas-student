# The phone client

Alarms, the journey, notifications and trip logging. Everything that only makes sense in a
pocket, and nothing that does not: reading a textbook and writing notes belong at the desk.

## Two ways to run it, and the difference matters

**From the desk, in a browser.** The core already listens on the home network (the logon
launcher and `restart.cmd` start it with `--bind 0.0.0.0`). Open `http://<this machine>:4317/mobile/`
on the phone and add it to the home screen. Pairing, the day's plan, the notes, Snap and trip
logging all work. What does **not** work is an alarm that rings while the application is closed —
a web page cannot ask the operating system to wake it, and the setup screen says so rather than
implying otherwise.

From another machine on the network only the phone's own routes, the pairing redemption and this
page answer; the desk itself answers only to the computer it runs on.

**Packaged, with Capacitor.** The same code, wrapped so the alarms are handed to Android itself.
This is the arrangement to trust for getting out of bed: the notification is scheduled with the
system, survives the app being closed, and does not need a network. It also makes the whole app
work offline properly, because a packaged app is served from inside itself.

## Building the Android app

`atlas apk` in the repository root, which runs `tools/phone-apk/build.mjs`. The result is
`ATLAS-phone.apk` in the repository root: a debug build, signed with a development key, for
installing on your own phone.

It builds in a folder of its own (by default `<home>/atlas-student-build/phone`; set
`ATLAS_APK_DIR` to change it), outside this repository and outside any synced folder — the
Android project is two hundred megabytes of generated Gradle output, and npm installs the four
Capacitor packages there, so the build works without pnpm. The toolchain it expects:

- **JDK 21** (for example Eclipse Temurin), with `JAVA_HOME` pointing at it;
- **Android SDK command-line tools**, with `ANDROID_HOME` pointing at the SDK, and
  `platform-tools`, `platforms;android-36` and `build-tools;36.0.0` / `35.0.0` installed.
  Only the licence those packages require (`android-sdk-license`) needs accepting.

`atlas apk` makes a debug build. `node tools/phone-apk/build.mjs --release` makes the release
build, signed with your release key; it reads the key from four environment variables —
`ATLAS_KEYSTORE` (the `.jks` file), `ATLAS_KEYSTORE_PASSWORD`, `ATLAS_KEY_ALIAS` and
`ATLAS_KEY_PASSWORD` — and refuses to start without them. Keep the keystore and its password out of
the repository: an update to an installed app must be signed with the same key, so losing it means
every phone has to uninstall and start again.

Three things the build does that a plain `cap add android` would not:

1. The phone client is built with **relative paths** (`--base ./`). The desk serves it under
   `/mobile/`; the packaged app serves it from its own root.
2. `native.js` is bundled in front of the app. It imports `@capacitor/local-notifications`,
   which registers the plugin on the global `Capacitor` object — the native bridge alone does not,
   and the phone code reaches the plugin through that global so the same bundle keeps running in
   a browser with none of it installed.
3. The manifest gets `usesCleartextTraffic` (the desk is plain HTTP on the home network — see
   below) and `USE_EXACT_ALARM`, so the alarm rings at its minute without a trip to Android's
   *Alarms & reminders* settings. The local-notifications plugin adds `POST_NOTIFICATIONS`,
   `SCHEDULE_EXACT_ALARM`, `RECEIVE_BOOT_COMPLETED` and `WAKE_LOCK` itself.

The app id is `dev.atlas.phone`. The camera button on **Snap** uses Android's own camera app
through the file chooser, so the app asks for no camera permission.

## What it stores

The day's plan and the queue of trips not yet reported, in local storage, under one key. Nothing
else — no database, no copy of the notes beyond the ones in the current bundle, and no credential
except the device token issued at pairing. "Forget this desk" on the Desk screen clears all of it.

## Pairing

The desk shows an eight-character code, good for ten minutes and usable once. The phone sends it
with the desk's address and receives a long-lived token in exchange; the desk stores only the
hash of that token. Revoking the phone on the desktop's Phone screen stops it on its next
request — nothing to do on the phone, which is the point when the phone is the thing that was
lost.

## What is not encrypted, and what that means

The phone talks to the desk over plain HTTP on the home network. `allowMixedContent` in
`capacitor.config.json` is what lets a packaged app — which runs from `https://localhost` — reach
an `http://192.168.x.x` desk at all.

So on the network the phone and the desk share, somebody who is already on that network could
read one day's plan in transit and, worse, the device token. That is the honest description; the
mitigations are the same ones the rest of the system relies on:

- the desk is only reachable at all when it is deliberately started with `ATLAS_BIND`, and the
  default is loopback, where nothing outside the machine can see it;
- a device token opens the phone's routes and nothing else — no export, no question bank, no
  settings;
- revoking the phone on the desktop invalidates the token immediately.

It is not a public-internet security model and does not pretend to be. A phone and a desk on one
home Wi-Fi is the threat model, and for anything more the answer would be a certificate the
phone trusts — which is a real cost to set up and worth doing only if the network stops being
one the student controls.
