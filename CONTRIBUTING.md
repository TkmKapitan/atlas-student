# Contributing to ATLAS

Thank you for helping. ATLAS is used by students to run their term, so a change is judged by one
question first: does it make a student's day more reliable, or less?

## Setting up

- Node.js **24 or later** and **pnpm 11**.
- `pnpm install`, then `pnpm typecheck` and `pnpm test`. Both must pass before every pull request.
- `pnpm start` runs the core on `http://127.0.0.1:4317` with a data folder in your home directory
  (`ATLAS_DATA_DIR` moves it — use a throwaway folder while developing).
- `pnpm ui:dev` runs the desktop client with hot reload; `pnpm phone:dev` the phone client.
- The Android app is built with `node tools/phone-apk/build.mjs` (see `apps/mobile/README.md`).

## How the code is laid out

| Package | What lives there |
| --- | --- |
| `packages/contracts` | Types and schemas shared by everything; no logic. |
| `packages/kernel` | Pure functions: the academic calendar, planning, reading, matching. No I/O. |
| `packages/store` | SQLite (encrypted), migrations, blobs, backups, exports, the keyring. |
| `packages/ingestion` | Parsers: PDF, OCR, the university catalogue, GTFS, academic calendars. |
| `packages/ai` | Providers (Ollama, OpenRouter, OpenAI-compatible), routing, budgets, redaction. |
| `packages/services` | The application: everything a screen asks for, built on the packages above. |
| `packages/server` | The local HTTP API, its security guard, and the sealed phone link. |
| `packages/sync` | Encrypted sync to a folder or a git remote. |
| `apps/desktop`, `apps/mobile`, `apps/shell` | The desktop client, the phone client, the Electron shell. |

The documents in `docs/` explain the reasoning behind the architecture, the data model, the
learning engine, AI routing, sync and security. Read the one for the area you are changing.

## Rules every change follows

1. **No personal data in the repository. Ever.** Fixtures are invented: invented lecturers, course
   codes, dates, stops and coordinates. Never paste a real syllabus, exam paper, timetable,
   handout, textbook page or file name from your own studies — not even "just for a test". The
   privacy scanner runs on every push: `node tools/privacy-scan/scan.mjs`.
2. **Nothing leaves the machine unless the student chose it.** A new outbound request needs a
   reason in the code and goes through the existing fetch helpers (`safeFetch` for addresses a
   student pasted).
3. **Secrets never reach a table, a log, an export or a screen.** Keys go to the sealed secrets
   file through `store.secrets`.
4. **Auto-imported facts are marked.** A date, a weight or a time that ATLAS read rather than the
   student typed is shown with its source and stays unconfirmed until the student confirms it.
5. **Tests with the change.** A bug fix comes with the test that would have caught it.
6. **Comments say why.** The code says what; a comment says why it is this way and not the obvious
   other way.
7. **Strings on screen go through `t()`** (`apps/desktop/src/i18n.ts`) with English and Turkish.

## Adapters: your university, your city

- **University:** a catalogue reader in `packages/ingestion/src/catalogue/` (programmes, courses,
  weekly topics) and the academic calendar in `packages/ingestion/src/calendar/academic.ts`, each
  with the public source it reads.
- **Transit:** a public GTFS feed URL and stop import in `packages/ingestion/src/gtfs.ts`.
- **Language:** a table of strings in `apps/desktop/src/i18n.ts`.

Open an issue with the *University / city adapter* template first, so the work is not duplicated.

## Pull requests

- One subject per pull request, with a description of what changes for a student.
- `pnpm typecheck`, `pnpm test` and the privacy scanner pass.
- Commits are signed off under the project's licence (AGPL-3.0-or-later).

## Releases (maintainers)

`.github/workflows/release.yml` builds the Windows installer, the portable zip and the phone app.
Push a tag such as `v0.1.0` and it ends in a **draft** release with the files and `SHA256SUMS.txt`;
read the draft, then publish it. It can also be run by hand from the Actions tab to try a build.

The phone app is release-signed only when the repository has the four secrets the workflow names
(`ATLAS_KEYSTORE_BASE64`, `ATLAS_KEYSTORE_PASSWORD`, `ATLAS_KEY_ALIAS`, `ATLAS_KEY_PASSWORD`).
The key never enters the repository; keep your own copy of it somewhere safe, because an app
signed with a different key cannot update the one students already have.
