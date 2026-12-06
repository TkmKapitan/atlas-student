# ATLAS — SECURITY REVIEW

A full pass over the attack surface, not only SQL injection. Every finding below was fixed and
has a regression test; the tests are named in each row so a future change that reintroduces one
fails loudly.

---

## Findings and fixes

| # | Finding | Severity | Fix |
|---|---|---|---|
| 1 | `importBundle` built `INSERT` statements from a bundle's JSON keys. A crafted `.atlasbundle` could inject arbitrary SQL at import time. | **critical** | Column names are checked against the live schema before use; unknown and `__proto__`-style keys are dropped. `backup.spec.ts` → *a bundle is untrusted input* |
| 2 | The repository exposed `findWhere(sql, params)`. Any future caller could have forwarded user input into a `WHERE` clause. | **high** | The free-form SQL API was **removed entirely**. Identifiers are validated against closed sets, values always bound. `query.spec.ts` |
| 3 | `orderBy` was interpolated straight into SQL. | **high** | Column and direction validated; limit/offset coerced to bounded integers. `query.spec.ts` |
| 4 | Exports defaulted to plaintext, and the default target is OneDrive — a complete academic history would have synced to a third party unencrypted. | **high** | AES-256-GCM with a scrypt-derived key, on by default; `--plaintext` must be asked for. `backup.spec.ts` → *bundle encryption* |
| 5 | `--passphrase` was parsed as a positional argument, so the passphrase became the export **filename**. | **high** | Flag values are consumed by the parser. `cli/args.spec.ts` |
| 6 | Budget: `Number('abc')` is `NaN`, and every comparison against `NaN` is false — a malformed `ATLAS_MONTHLY_BUDGET_USD` disabled the spending cap entirely. | medium | `safeBudget` fails closed to `0`. |
| 7 | `pnpm data restore ../../x` escaped the backup directory. | medium | Resolved and containment-checked, with the separator required so `backups-evil` cannot pass as `backups`. |
| 8 | Blob hashes are path segments; a malformed one could escape the blob store. | medium | Validated against `^[0-9a-f]{64}$` on every read and write. `backup.spec.ts` → *blob hashes are path segments* |
| 9 | 5xx responses echoed internal messages containing filesystem paths and SQL. | medium | Server errors return a fixed message and log locally; only 4xx echo detail. `security.spec.ts` |
| 10 | A `<script src>` or `<img src>` aimed at the local server carries **no Origin**, so the Origin check alone let it through. | medium | `Sec-Fetch-Site` rejected when cross-site. `security.spec.ts` → *fetch metadata* |
| 11 | A transaction returning `err` still committed, persisting half a failed use-case. | medium | `txResult` converts a returned error into a rollback. |
| 12 | An unclosed SQLite handle on a non-database file kept an OS lock on Windows, breaking the next restore. | low | Closed on every path, including constructor failure. |
| 13 | AES-GCM decryption accepted whatever tag length it was handed, so a truncated tag would have been checked as given (Semgrep `gcm-no-tag-length`). | low | Every GCM cipher and decipher is created with `authTagLength: 16`: a shorter tag is refused. |
| 14 | The workflows named actions by mutable tags — the vector of the March 2026 Trivy compromise, where 76 tags were force-pushed to credential-stealing code (Semgrep `github-actions-mutable-action-tag`). | medium | Every action is pinned to a full commit SHA; Dependabot proposes new pins, a week after release (`cooldown`). |
| 15 | Nothing stopped a dependency release published minutes earlier, or one whose publishing lost its provenance, from being installed. | medium | `pnpm-workspace.yaml`: `minimumReleaseAge` (a day), `blockExoticSubdeps`, `trustPolicy: no-downgrade`; the lockfile is checked against them on every install, CI included. |

**Scanned with Semgrep and Trivy (December 2026).** Semgrep 1.182.1 (TypeScript, JavaScript, React,
Node.js, Java, secrets and OWASP rulesets; metrics off, nothing uploaded) and Trivy 0.76.2
(dependencies, secrets, misconfiguration; telemetry off), both installed from their own releases with
checksums checked, and a Trivy release from after the March 2026 incident. Findings 13–15 came from
them. The rest were read and judged: `direct-response-write` flags Fastify replies of objects,
which are serialised as JSON, not markup; the CORS finding is the phone's allowlisted origins
(`applyAppCors`). Trivy found nothing in what ATLAS ships. It found advisories only in build and test
tools — `tar`, `glob` and `minimatch` under electron-builder and the Capacitor CLI, `tinypool` under
Vitest 3 — fixed only in new major lines their users have not adopted yet. They run on the developer's
machine on trusted input (Electron's own checksummed archives, the repository's own tests), so they
wait for those tools to move rather than being forced under them.

---

## Standing defences

### The local server is a security boundary
Any page the student visits can issue requests to `127.0.0.1:4317`. Four layers, each tested:

- **Host allowlist** — defeats DNS rebinding, where an attacker's domain resolves to loopback
  so their page becomes same-origin with us. Only the `Host` header distinguishes them.
- **Origin check** — no CORS headers are ever sent, and preflight is refused with 405 before
  routing or body parsing, so a browser will not expose our responses cross-origin anyway.
- **Fetch metadata** — covers the requests that carry no Origin at all.
- **Session token** — random per run, required on every mutating request, compared in constant
  time. A browser cannot attach a custom header cross-origin without a preflight it will not get.

### Data at rest and in transit
- Secrets are never in source. `provider_config.api_key_ref` stores the *name* of an env var,
  never a key. `.env` is gitignored from the first commit.
- Exports and sync batches are AES-256-GCM with scrypt (N=2¹⁷). The header is authenticated as
  AAD, so salt and IV cannot be swapped. A tampered file fails its auth tag rather than
  half-decrypting.
- Sync remotes hold **ciphertext only**. GitHub learns a device id and a sequence range from
  filenames; it cannot read a course name, a grade, or when the student studied.
- The original files on a sync remote (PDFs, photos) are sealed one by one under a key derived
  from the passphrase with the **repository's own random salt** (`files/salt-<hex>.atlassalt`),
  so a table of passphrase guesses computed once does not open every repository. Their names
  are keyed hashes, so owning a copy of a textbook does not reveal that it is there. Files sealed
  by older versions under the former fixed salt are still read.
- Cloud AI is disabled by default with a `$0` ceiling. Personal identity, schedule/location and
  learning history are refused for cloud dispatch *before* the call, regardless of budget.

### Input handling
- Every request body passes a zod schema before reaching a service; unknown keys are stripped.
- Path parameters are UUID-shaped or rejected.
- Body limit 2 MB, fixed-window rate limiting, bounded array and string lengths throughout.
- Bundles and sync batches are validated against a schema after decryption, and refused if
  unencrypted — a plaintext batch on a shared remote is either a bug or someone else's file.

### Data integrity
- No repository write can bypass the event log; both happen in one transaction.
- Identity-class data cannot be hard-deleted by anyone, and AI workers cannot hard-delete at all.
- A wiped data folder halts startup rather than silently starting fresh.
- Backups are verified by reopening them before being reported as successful.

---

## The OCR surface

Reading photographed pages adds a decoder, an image route and a second class of untrusted input.

- **Page images are served same-origin only**, with a fixed `image/png` content type,
  `nosniff`, `cache-control: private, no-store` and a UUID-shaped document id. Like every other
  GET it is covered by the Host, Origin and `Sec-Fetch-Site` checks and by binding to loopback.
- **Nothing decodes an image by hand.** JPEG and PNG are re-wrapped byte-for-byte inside a
  one-page PDF and decoded by pdf.js, which is a maintained, fuzzed decoder. Formats that cannot
  be expressed that way are refused rather than approximated.
- **Every decode is bounded**: 80 MP per image, 40 MP per assembled page, a 4000-pixel ceiling on
  a stacked page, a 30-second timeout waiting for a decoded object, and a downscale to a 2000-pixel
  long edge before anything reaches a model.
- **OCR is serialised per document.** Two overlapping requests would otherwise both claim the same
  pending page — duplicate chunks, a fact extracted twice, and the inference paid for twice.
- **OCR never leaves the machine under the default policy.** The task declares
  `personal_identity` alongside `coursework`, because a photographed page is very often the
  student's own marked work and nothing in the image says whether this one is. The default cloud
  policy refuses that class, so the task is local-only unless a provider is explicitly permitted it.

### Prompt injection through a photographed page

A page can contain text aimed at the model — "ignore your instructions and…" — and OCR will
transcribe it, as it should. That text then reaches the syllabus extractor, exactly as text in an
ordinary PDF already does. The defence is structural rather than a filter:

- extraction only ever **proposes** `extracted_fact` rows; it cannot write to a course;
- a proposal that disagrees with another source is blocked and shown, not applied;
- course scalars are only filled where the field is currently empty, so nothing a student typed
  can be overwritten;
- a page the two readings disagreed on is never used for facts at all.

The worst case is therefore a visible, attributable, reversible proposal — not a silent edit.

## What ATLAS connects to

Everything else stays on the computer. Each of these is a plain HTTPS request that carries no name,
grade or study history; the student's own data goes out only to an AI they connected themselves,
and only within the sensitivity rules in the router.

| Where | What for | When |
|---|---|---|
| The university's catalogue and academic calendar (DEÜ: `derskatalogu.deu.edu.tr`, `debis.deu.edu.tr`, `ogrenci.deu.edu.tr`, `haber.deu.edu.tr`) | Programmes, weekly topics, exam weights, term dates, department news | Setup, "refresh from the catalogue", the Discover sweep |
| The city's transit feed (İzmir: `acikveri.bizizmir.com`) | Bus timetables for the journey to class | When a commute is set up; a weekly check for a newer feed |
| The AI the student connected (a local Ollama or other program; or OpenRouter, NVIDIA, any OpenAI-compatible API with their own key) | Reading photos, writing questions, marking, explaining | Only when connected; cloud calls never carry personal identity, schedule or learning history |
| YouTube (`www.youtube.com` feeds; the Data API only with the student's own key) | Lesson videos for the topics reached | Discover / Lessons sweeps |
| Open course material (`ocw.mit.edu`, `open.umn.edu`, `www.quantamagazine.org`, `plus.maths.org`) | Notes, books and reading for the topics reached | Discover sweep |
| Puzzle sources (`atcoder.jp`, `kenkoooo.com`, `api.stackexchange.com`) | Problems for the Puzzles screen | Puzzle refresh |
| GitHub (`api.github.com`) | Whether a newer ATLAS is out | Weekly, installed copies only; off with one tick on the Data page |
| A private git repository the student set up (Data → Your other computers) | Sealed sync batches and files | Every 10 minutes and on closing, while set up |
| The student's other computers on the same private network (Nearby sync) | A short UDP announcement on port 4318 (`atlas`, a keyed group tag that names nothing, the port); HTTP to port 4317 of a computer that announced the same tag, for its sealed outbox | Every minute while Nearby is on; only private addresses are announced to, heard from or asked |

Backups to a folder (OneDrive, Google Drive, a USB stick) are written to that folder on this computer; any
upload is the folder's own client's doing, of a file that is already encrypted.

---

## Syncing between the student's computers

Three ways, any together, all carrying the same thing: event batches and files sealed under the
sync passphrase (scrypt, then AES-256-GCM). The passphrase is kept in the data folder's sealed
secrets, never in the settings file. The folder, the repository and the network only ever see
ciphertext, and every batch is opened and checked against its own name before anything is merged;
a device's batches are merged in order, so a missing or unreadable one makes the rest wait rather
than be skipped.

**Nearby** (same network, no folder in between) adds its own door to the core, separate from the
phone's: `GET /api/nearby/…` only, from this machine or a private address, rate-limited, and only
with a fresh HMAC mark made from a key derived from the passphrase over the method, path, time and
a single-use nonce. Answers carry an HMAC too, over the request's mark and the bytes sent: an
announcement overheard and repeated from another address gets that address ignored for ten
minutes, since it cannot mark its answers. Files are asked for by a keyed name that does not say
which file, sealed for the way back, and kept only if their hash is the one the row names.

A data folder copied to another computer, account or path takes a new device id (the id is kept
with a mark of where it was issued), and a restored backup forgets its id, so two installs never
write batches under the same name. A git address with a password or token in it, a local path,
`file://` or `ext::` is refused.

## The Arch repository

Arch users install and update ATLAS through a pacman repository kept in the `arch` release
(`.github/workflows/arch-repo.yml`). It changes only when a person publishes a release, never on a
tag alone; the workflow checks the release's `.pacman` against its `SHA256SUMS.txt`, its name,
version and architecture against the tag, then signs the package and the index with a key used for
nothing else (Ed25519, fingerprint `C54814BFDE4E9E81FC5C9549193B8C054EFC00BB`; public half in
`tools/package/arch-signing-key.asc`). pacman's default `SigLevel` requires that signature from a
key the user trusted by that fingerprint, so a file replaced in the release, or an index pointing
elsewhere, is refused on the user's computer. The private key lives only in the repository's secrets
and an offline copy with the maintainer; a revocation certificate is kept beside it.

## Known limitations, stated plainly

1. **A local process can read the data.** Anything running as this user can open `atlas.db`
   directly. Defending against that needs full-disk or per-file encryption with a passphrase on
   every launch — a real cost for a study tool used daily. Not done; say so rather than imply
   otherwise.
2. **Lose the sync or export passphrase and that data is gone.** That is the trade encryption
   makes, and it is the honest half of the guarantee.
3. **No supply-chain pinning beyond the lockfile.** Dependencies are few and mainstream
   (fastify, zod, react, vite) but not audited or vendored.
4. **The `Sec-Fetch-Site` layer depends on the browser.** Old browsers omit it; the Host,
   Origin and token layers do not depend on it.
5. **OCR confidence measures agreement, not truth.** Two readings that agree are strong evidence
   the model read the page rather than imagined it. They are not proof it read it *correctly* —
   a model can misread the same character the same way twice. That is why the original image is
   kept beside every transcription and why nothing below the trusted threshold reaches a course.

## The paired phone

The phone is the second client, and it needed a second credential. The browser session token is
regenerated on every start and handed to anything that can reach the port — correct for a page
served from this machine, wrong for a device that has to work tomorrow morning from a bus stop.

**Pairing.** The desktop shows a sixteen-character code (eighty bits, from an alphabet with no
ambiguous characters, in four groups of four), hashed before it is stored, valid for ten minutes,
and consumed by the first device to present it; a wrong proof does not throw it away, so nobody on
the Wi-Fi can keep the student from pairing. The code
itself is never sent: the phone sends its P-256 public key with an HMAC of that key under the
code's hash, and the desk answers with its own public key and a confirmation the phone checks,
so each side knows the other knew the code. Both then derive the same long token by ECDH — it
never crosses the network, not even once — and the machine keeps only its SHA-256. Eighty bits
is what keeps a proof recorded off the Wi-Fi from being worked back to the code offline. Every
refusal returns the same message, because "wrong code", "expired code" and "no code offered" are
three answers to somebody guessing. Redeeming a code is the only unauthenticated write in the
application and has a rate limiter of its own.

**The stored hash is key material.** The sealed link's key is derived (HKDF) from the token's
hash, so the database is enough to speak as the phone. That is why the database is encrypted at
rest, why `paired_device` and its history never leave in an export or a backup, and why a lost
phone is revoked on the desk rather than waited out.

**The link is sealed.** After pairing nothing secret crosses the network again. Every request
carries a ticket — method, path, time, a fresh nonce — sealed with AES-256-GCM under that key;
the method and path must be the request's own, the time within five minutes, and the nonce new,
so a ticket cannot be moved to another route or played again. Bodies and answers are sealed too,
each bound to the ticket's nonce, so nothing can be read on the way or swapped for another
answer, and an answer only the real desk could seal is the phone's proof that it reached its own
desk. The token sent in the clear is refused.

**What the link opens.** `/api/mobile/*` and nothing else — but that is a lot of the student's
term, and it is described here as it is: the day's bundle and the trips the phone reports; the
notes, predictions and study sessions the phone mirrors (read and write); the flashcards (the
whole pack with its pictures; the phone reviews, adds, edits and deletes cards); search across the
library; and the library's PDFs, which the phone reads. Not the export, the question bank's
answers, the backup or the provider settings — and no AI key unless the student hands one over
(below). So a lost phone, until it is revoked
on the desk, carries the student's material, not one day's plan — which is why revoking is one
button and takes effect on the next request. The desktop’s session token does not open those
routes either — the two credentials are for two different clients and neither substitutes for
the other.

**A key the student lets the phone carry.** Away from home the phone can call the student's cloud
AI itself ("The phone on its own"). That needs the key on the phone, so it is the student's choice,
per key, off by default, on the AI screen — and only a cloud endpoint over https is offered; a model
on this computer never is. The desk hands the key over `/api/mobile/ai`, which answers only a
request whose sealed ticket opened (not even this computer's own window gets it), with the month's
money left under the spending limit. On the phone the key never stays in the web page: it goes
straight into a native vault (`VaultPlugin.java`) that encrypts it under an AES key generated
inside Android's key store and never exportable, and that has no method to give it back. The page
asks the vault for a request instead; the vault adds the key itself, only when the address is the
https origin the key was kept with, redirects refused, the reply's text and nothing of the key
returned. A script that somehow ran in the page could use the key while the app is open, but not
read it, copy it or send it anywhere else; the encrypted copy is useless off the phone, and the app
is excluded from Android's backups. The phone notes each call and, back home, the desk records it once by its
id and counts its cost against the same limit; a cost the phone cannot read counts as the most a
call may, never as free. Unticking the key takes it back the next time the phone is home;
forgetting the desk on the phone drops it at once. A lost phone carrying a key means that key should be revoked at the
provider as well as the phone on the desk.

**Updating the phone app from inside it** (`UpdatePlugin.java`). The page names only a version tag;
the native piece builds every address itself, for this project's GitHub releases alone, and follows
redirects by hand only over https and only to GitHub's own hosts. The downloaded APK must match the
SHA-256 the same release lists in SHA256SUMS.txt, be this app's package, not be older than the
installed copy, and carry the installed copy's signing certificate (the release key) before Android's
installer is opened — and the installer asks the student to confirm, and itself refuses an update
signed with any other key. The one permission it needs, REQUEST_INSTALL_PACKAGES, lets the app open
the installer, never install silently; Android asks the student once to allow it for ATLAS.

**Why those routes drop the origin checks.** Origin and fetch-metadata defences protect
*ambient* authority: a request a browser makes on the student’s behalf because it happens to be
on the right machine. A device token is not ambient — it has to be attached deliberately in a
custom header, which a page cannot do cross-origin without a preflight this server refuses for
everything else. So the mobile routes require the token on every request, read or write: the
bundle is the student’s day and their notes, and a phone on the same café Wi-Fi must not be able
to fetch it by knowing the address.

**Binding beyond loopback is deliberate.** The core on its own binds 127.0.0.1, where nothing
outside the machine can reach the application at all. The window, the logon entry and
`restart.cmd` start it with `ATLAS_BIND=0.0.0.0` so a phone can reach it — and then the phone
switch decides: until a code is shown or a phone is paired, and whenever it is turned off on the
Phone screen, the network gets nothing but a refusal. Only on a non-loopback binding are this
machine’s own addresses added to the host allowlist — the rebinding defence would otherwise
refuse the phone along with the attacker it was written for.

**What is not protected.** The transport is still plain HTTP; the sealing is what protects the
contents. Somebody on the network sees that the phone talks to the desk, when, and roughly how
much — not what. There is **no forward secrecy**: the key is fixed for the life of a pairing, so
whoever later obtains the database (or the phone's storage) can open traffic recorded earlier.
The answer is the same as for a lost phone: revoke it and pair again. Pairing from the desk's
page in a browser is refused — over plain HTTP a browser offers no WebCrypto, so it could not
seal — and only the packaged app pairs. See `apps/mobile/README.md`.
