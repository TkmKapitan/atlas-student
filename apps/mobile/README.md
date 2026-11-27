# The phone client

Alarms, the journey, notifications and trip logging. Everything that only makes sense in a
pocket, and nothing that does not: reading a textbook and writing notes belong at the desk.

## Two ways to run it, and the difference matters

**From the desk, in a browser.** With the core listening on the home network (`ATLAS_BIND=0.0.0.0`),
`http://<this machine>:4317/mobile/` opens on the phone — but it cannot pair. Every request to
the desk is sealed, and a browser offers WebCrypto only to a secure context, which a page over
plain HTTP is not; rather than fall back to sending a secret in the clear, the page says so and
stops. It is useful for seeing the screens, not for using them.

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

The desk shows a sixteen-character code, good for ten minutes and usable once. The phone never
sends it: it sends its public key with a proof that it knows the code, the desk answers with its
own key and a proof back, and both derive the same long token by ECDH — so the token never
crosses the network either. The desk stores only the token's hash, and the link's key is derived
from that hash, which is why the desk's database is encrypted and never exports the paired
phones. Revoking the phone on the desktop's Phone screen stops it on its next request — nothing
to do on the phone, which is the point when the phone is the thing that was lost.

## What is sealed, and what is not

The phone talks to the desk over plain HTTP on the home network. `allowMixedContent` in
`capacitor.config.json` is what lets a packaged app — which runs from `https://localhost` — reach
an `http://192.168.x.x` desk at all. What travels over it is sealed: every request carries a
ticket encrypted with AES-256-GCM under the link's key (method, path, time and a fresh nonce, so
it cannot be moved or replayed), and every body and answer is sealed and bound to that ticket.
The token is never sent; sent in the clear, it is refused.

What somebody on the same network can still see is that the phone and the desk talk, when, and
how much. What they cannot get is the plan, the notes or anything that lets them be the phone.

What the sealing does not give is **forward secrecy**: the key lasts as long as the pairing, so
somebody who later gets the desk's database or the phone's storage could open traffic they
recorded before. The mitigations are the ones the rest of the system relies on:

- the desk is only reachable at all when it is deliberately started with `ATLAS_BIND`, and the
  default is loopback, where nothing outside the machine can see it;
- the link opens the phone's routes and nothing else — no export, no backup, no settings, no AI
  keys. Those routes still reach a good deal (the notes, the library's PDFs, search), so a lost
  phone should be revoked;
- revoking the phone on the desktop ends it immediately, and pairing again makes a new key.

A phone and a desk on one home Wi-Fi is the threat model this was built for.
