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

## Supported versions

Only the latest release receives security fixes during the pre-1.0 period.

The design of the security model is described in [docs/SECURITY.md](docs/SECURITY.md).
