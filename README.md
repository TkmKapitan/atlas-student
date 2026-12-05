# ATLAS

**A free, open-source study system for university students — local-first, private, and built for
how a term actually goes.** It starts with Dokuz Eylül University (DEÜ) and is designed so other
universities and cities can be added.

[Türkçe](README.tr.md)

> **Status: test release (0.1.3).** Download it from [Releases](https://github.com/TkmKapitan/atlas-student/releases/latest); the
> [user guide](docs/GUIDE.md) shows the first steps ([Türkçe kılavuz](docs/KILAVUZ.md)). It is new:
> expect rough edges, and please report them in [Issues](https://github.com/TkmKapitan/atlas-student/issues). Not an official DEÜ
> application.

## What it does

- **Knows your term.** Pick your university and programme; ATLAS reads your courses, their weekly
  topics and the term dates from the university's own catalogue and academic calendar — shown with
  their source and marked unchecked until you confirm them.
- **Plans the day.** A daily mission from your timetable, exams and what you are behind on; the
  commute and the wake-up time worked out from your own trips.
- **Reads what you give it.** Lecture notes, textbooks, photos of the board, announcements: filed
  under the right course and week, exam dates put in the calendar (unconfirmed until you say so).
- **Helps you learn, not just read.** A PDF reader whose links work, cards with spaced repetition,
  practice questions like your course's exams, past papers, a possible exam, short interactive
  lessons, and a coach that says where the gaps are. **Teach it back** (the Feynman technique):
  explain a topic as if to a child, and the AI listens as that child and as a tutor holding your
  own notes — the questions a child would ask, the gaps to reread, and a simpler next round.
- **Goes with you.** An Android app paired to your computer over your home network with an
  end-to-end sealed link: the day's plan, cards and reading on the bus; trips logged as they happen.
  Going away for a few days? One tap at home keeps every course PDF, the cards for the whole trip
  and practice on the phone, so you keep studying with no computer at all.

**How to use it:** the [user guide](docs/GUIDE.md) ([Türkçe](docs/KILAVUZ.md)).

## Privacy

- **Everything stays on your computer.** There is no ATLAS server and no account.
- **Encrypted at rest.** The database, your files and the backups are encrypted; a copy of the data
  folder is useless without its key, which is held for your account on the computer (by Windows,
  the Mac's Keychain or the Linux desktop's keyring) and, if you set one, by a recovery password.
- **AI on your terms.** ATLAS works best with a model running on your own computer (Ollama, LM
  Studio, llama.cpp…). You can also connect OpenRouter's free models or any OpenAI-compatible API
  with your own key (the AI screen shows step by step how to get a free NVIDIA or OpenRouter key),
  under a monthly spending limit that starts at 0 — free models only — and what is sent is
  coursework, never your name or schedule. Or go without AI.
- **Backups you control.** Every week an encrypted copy of everything goes to a folder you choose
  (OneDrive, Google Drive, a USB stick; the newest three kept), and the setup wizard brings it back on
  a new computer with your password.
- **All your computers in step.** Windows, Mac and Linux, two computers or one with two systems: they
  sync directly on the same Wi-Fi, through a shared folder, or through a private GitHub repository —
  any of them, all sealed with a passphrase only your computers know.

## Getting started

**Students:** the installers are on the [Releases](https://github.com/TkmKapitan/atlas-student/releases/latest)
page, together with the Android app. None needs Node or a terminal, and ATLAS tells you when a new
version is out.

- **Windows:** the setup program (recommended) or a portable zip. Neither is code-signed yet, so
  SmartScreen asks once whether to run it. Unzip the portable copy inside your own user folder
  (Documents, for example), not straight onto C:\ or a second drive, where other accounts on the
  computer could change it.
- **Mac** (macOS 13.5 or later): the `.dmg` for your Mac — `arm64` for Apple silicon (M1 and
  later), `x64` for Intel — then drag ATLAS into Applications. It is not notarized by Apple, so the
  first time macOS will not open it: go to **System Settings → Privacy & Security** and press
  **Open Anyway**.
- **Linux** (Ubuntu, Debian, Mint…): the `.deb` package, installed with
  `sudo apt install ./ATLAS-<version>-linux-amd64.deb`. **Arch** (Manjaro, EndeavourOS): a signed pacman
  repository, so `pacman -Syu` keeps ATLAS current — five lines in the
  [guide](docs/GUIDE.md) (key fingerprint `C54814BFDE4E9E81FC5C9549193B8C054EFC00BB`).

Setup takes four screens: language, department, courses, AI.

**Developers:**

```bash
# Node.js 24+ and pnpm 11
pnpm install
pnpm typecheck
pnpm test
pnpm start            # the core on http://127.0.0.1:4317
pnpm ui:dev           # the desktop client with hot reload
pnpm package          # ATLAS-Setup-<version>.exe and a portable zip, in release/
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for the layout of the code, the tests, and the rules every
change follows — above all: no personal data in the repository, ever.

## Adding your university or city

ATLAS keeps universities, transit systems and languages as adapters. DEÜ (catalogue and academic
calendar) and İzmir's ESHOT (GTFS) come first. Another university needs its catalogue reader and its
calendar; another city needs its public GTFS feed. Open an issue with the *University / city
adapter* template to start one.

## Security

Please report vulnerabilities privately — see [SECURITY.md](SECURITY.md).

## Licence

[GNU Affero General Public License v3.0 or later](LICENSE). You may use, study, change and share
ATLAS; if you run a changed version for others, you share its source too.
