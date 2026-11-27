# Security policy

ATLAS keeps a student's whole term — notes, timetable, movement history, grades — on their own
computer and phone. A vulnerability here exposes one person's private life, so reports are taken
seriously and handled quickly.

## Reporting a vulnerability

Please **do not open a public issue.** Report privately in one of these ways:

- GitHub: **Security → Report a vulnerability** on this repository (private vulnerability
  reporting), or
- e-mail: **atlas.student.app@gmail.com** with "SECURITY" in the subject.

Include what you found, how to reproduce it, and what an attacker would need (same Wi-Fi? a
malicious web page? access to the computer?). You will get an answer within a week, and a fix or a
plan within thirty days for anything serious. Credit is given in the release notes unless you
prefer otherwise.

## Scope

In scope: the local server and its API, the desktop and Electron shell, the phone app and its sealed
link to the desktop, data-at-rest encryption, backups, exports and sync, AI provider handling, and
the build and release pipeline.

Out of scope: attacks that need the student's unlocked Windows account (they can already read
everything), denial of service against your own machine, and third-party services ATLAS can be
connected to (Ollama, OpenRouter, other APIs) except where ATLAS misuses them.

## Known limitations (to be fixed before 1.0)

- **Other accounts on the same computer.** While ATLAS runs, its local API answers on
  `127.0.0.1`, which every Windows account on that computer can reach: on a shared or lab PC with
  fast user switching, another account could read the open term and act on it. The data at rest
  stays encrypted to your account; this is about the running session. A per-account secret
  between the desktop window and the core is planned. Until then, do not leave ATLAS running on a
  computer other people log in to.
- **The phone's link token** is kept in the app's private storage rather than the Android
  Keystore, and there is no app lock yet. Both are planned for the beta.

## Supported versions

Only the latest release receives security fixes during the pre-1.0 period.

The design of the security model is described in [docs/SECURITY.md](docs/SECURITY.md).
