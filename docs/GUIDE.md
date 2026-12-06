# ATLAS user guide

ATLAS is a study system that knows your term, plans the day and helps you learn. Everything stays on
your own computer; there is no account and no ATLAS server. This guide covers everything briefly,
from installing to the phone and backups. [Türkçe](KILAVUZ.md)

## 1. Installing

1. Download ATLAS for your computer from the [Releases](https://github.com/TkmKapitan/atlas-student/releases)
   page. You can check any file against `SHA256SUMS.txt` there.

   - **Windows:** run **ATLAS-Setup**. (The zip runs without installing; unzip it into your own user
     folder, such as Documents — not a folder every account can change.) If Windows says "Windows
     protected your PC" (SmartScreen), press **More info → Run anyway**: ATLAS is not signed with a
     paid code-signing certificate, so this warning appears.
   - **Mac** (macOS 13.5 or later): open the `.dmg` for your Mac — `arm64` for Apple silicon (M1
     and later), `x64` for Intel (Apple menu → About This Mac tells you which) — and drag ATLAS into
     **Applications**. Open it from there. ATLAS is not notarized by Apple, so the first time macOS
     says it cannot be opened: press **Done**, go to **System Settings → Privacy & Security**, scroll
     down, press **Open Anyway** next to ATLAS and confirm. (On macOS 13 and 14, right-click ATLAS
     → **Open** → **Open** also works.)
   - **Linux** (Ubuntu, Debian, Mint and other Debian-based systems): install the `.deb` with
     `sudo apt install ./ATLAS-<version>-linux-amd64.deb`, then open ATLAS from your applications.
   - **Arch Linux** (and Manjaro, EndeavourOS): add the ATLAS repository once; from then on
     `sudo pacman -Syu` updates ATLAS together with the rest of your system.

     ```bash
     curl -fsSLO https://github.com/TkmKapitan/atlas-student/releases/download/arch/atlas.asc
     sudo pacman-key --add atlas.asc
     sudo pacman-key --lsign-key C54814BFDE4E9E81FC5C9549193B8C054EFC00BB
     printf '\n[atlas]\nServer = https://github.com/TkmKapitan/atlas-student/releases/download/arch\n' | sudo tee -a /etc/pacman.conf
     sudo pacman -Syu atlas
     ```

     The third line trusts only the key with this fingerprint, and only for packages: compare it
     with the one here. Every package and the repository index are signed with it, and pacman
     refuses anything that is not. (A downloaded `.pacman` also installs with
     `sudo pacman -U ./ATLAS-<version>-linux-x64.pacman`, but then it is not updated by itself.)
2. On first start the **setup wizard** takes four steps:
   - **Language** — Türkçe or English; change it any time under **Settings → General**, with the
     night or day look (night unless you choose otherwise).
   - **Your department** — pick your university and programme. The term dates are read from the
     academic calendar and shown as "not checked yet" until you confirm them.
   - **Your courses** — tick this term's courses. Open "Other semesters" for courses repeated from
     earlier or later years; add one that is not listed by its name or code.
   - **Your AI** — connect a model, or go on without one (section 6).
3. Coming from another computer? Use **"Moving from another computer? Bring your work"** on the first
   screen to restore your backup (section 9).

## 2. Every day: Today

**Today** is where ATLAS opens:

- **Do this now** — the single next step (cards to review, a week to start, a reading left halfway)
  and what follows it.
- **Today's quests** — small goals for the day, each worth XP.
- **Race yourself** — this week's answers right from memory against last week's you at the same
  moment, your record week and your usual week. Only what you show counts, never minutes, and
  there is no ranking against other students: your record stays on your computer.
- **How you studied this week** — minutes of reading against minutes of getting it back out
  (checks, questions, cards). Testing yourself and spacing it out work best; rereading and
  highlighting least. Aim for more than half on recall.
- **Your courses** — each course's weeks as coloured boxes: learned, started, not yet.
- **Exams**, **weakest topics** and **improvement** — what is coming and where the gaps are.

**Day** shows the timetable, the journey and when to leave; **Calendar** shows the week. Click empty
space to add an event or a day off.

## 3. Studying

- **Study** — open a topic and its pages (the lecturer's notes, the book, your own notes) come side
  by side. After reading, the **check** is a short test; pass it and the topic is learned.
- **Cards** — spaced repetition. Space turns a card, 1–4 rates how well you remembered. Make a card
  while reading by selecting a sentence or clipping part of a page; ATLAS also makes cards from your
  notes by itself.
- **Teach it back** — the Feynman technique: explain the topic as if to a child who knows nothing of
  it. The AI asks the plain questions a child would, shows where you got stuck and what to reread,
  and then you explain again, simpler, with an everyday comparison.
- **Practice** — questions like the ones your course asks, and the marks you lost, tried again.
- **Play** — short interactive lessons (Paths), quick recall (Bites) and reflex drills (Gym). A lesson
  opens on a story, asks you to guess before telling (nothing is graded), pictures the idea with an
  everyday analogy and ends with a memory hook you can keep as a card. Older lessons have a
  **Write it again with a story** button.
- **When a check is not passed** — it is shown as a map, not a grade: what to read again, and the
  topics you failed first and passed later. **Exams** has a folded card, open in the week before a
  dated paper, against exam nerves: read the racing heart as readiness, ten minutes of writing the
  worries down (never saved), and your own record.
- **Prepare** — what the next class most likely covers, and what to look at first.
- **Coach** — the week's review and the biggest gaps.
- **Focus** — pick what the session is for. The time guard is quiet by default; choose **Visible
  timer** for Pomodoro blocks (25 + 5 or 50 + 10) and a box (the session's plan at your pace)
  counting down, against Parkinson's law. The timer only keeps your time in hand: success is never
  measured by the time spent, always by what you achieve. Working on paper, tap ✓ ½ ✗ at the top
  for each problem as you finish it: it answers at once and counts in your week.
- **Sounds** — a short, quiet sound for a right answer, a lesson or check finished, a problem
  ticked off on paper, a card put away and the end of a break; never for a wrong answer. Turn them
  off under **Settings → Look and language** (or with 🔊 in the time guard). Off by default on a phone.
- **Exams** and **Possible exam** — dates and weights, readiness, and a mock paper built from the
  course's past papers.

Everything an AI made carries a "may be wrong" note: your own sources come first.

## 4. Adding documents and photos

Add lecture notes, books, slides and photos of the board from **Library** or **Courses**. ATLAS reads
which course and week they belong to; an exam date it finds goes in the calendar, unconfirmed until
you say so. Scanned pages are transcribed by a local vision model.

**Library → Track** shows what you have added: every course at once (a column per kind — the
lecturer's notes, the book, past papers, your notes, class photos — with the missing ones marked;
a column per file type — PDF, photo, Word, slides, text, web page, notes app; and how many reached
weeks have photos or notes), or one course with its weeks as boxes (filled, reached but empty, not
yet) and its files, filtered by kind and by file type.

**Notes taken on a tablet** (GoodNotes, Notability, Samsung Notes, OneNote…): export them as a PDF
or as pictures and add them in **Library** (choose "Notes written on a tablet"), or on an Android
tablet with the ATLAS app choose **Share → PDF → ATLAS** in the note app. A PDF a note app made is
recognised by itself; every page is then read from its picture in the background, handwriting
included (this needs a model that reads pictures). The app's own notebook files (.goodnotes, .note,
.sdocx, .one) cannot be read — ATLAS says where the app's PDF export is.

## 5. The phone

1. Install **ATLAS-phone.apk** on the phone.
2. On the computer open **Phone** and press **Show a pairing code**: an address and a code appear.
3. On the phone open **Desk** from the menu and enter them. Phone and computer must be on the same Wi-Fi.
4. When the phone asks, **allow notifications**. Android does not show any until you do.

**Updates.** Once a day the phone asks GitHub whether a newer ATLAS is out (turn it off under
**Settings → App version**). When one is, **Update** appears on **Now** and in Settings: it downloads
the release's phone app, checks it matches the fingerprint the release lists and carries ATLAS's
release key, and opens Android's installer; your data stays. The first time, Android asks you to let
ATLAS install apps — allow it and come back. Updating from 0.1.6 or earlier: install the new APK by
hand once; from then on the button does it.

**Notifications.** The phone rings by itself, with the app closed and away from home: classes and
exams (turn them on under **Settings** on either side: before every class, and a day and an hour
before every exam), the evening study reminder, the alarms for the journey, and anything new the
computer has to say. It takes the reminders of the next day and a half each time it is home.

The link is sealed end to end. The phone has the day's plan, cards, reading, practice, the calendar
and trip logging. Going away for a few days? Tap **Away (trip)** at home: every course PDF, cards for
the whole trip and practice go onto the phone, so you study without the computer; your answers go
back to the desk when you are home.

**On my own.** With a cloud AI key (OpenRouter, NVIDIA or any https API), the phone can use the AI
by itself away from home. On the computer open **AI** and tick the key under **The phone on its
own**; the next time the phone is home it takes the key and a study pack (the topics the class has
reached, with their sources, lecturers' names taken out). Then **On my own** on the phone asks about
a topic, listens to it taught back, and writes and marks a short check. When the phone is home
again its checks count on the desk like ones taken there, and its AI spending counts against the
same monthly limit. Untick the key and the phone forgets it the next time it is home.

## 6. AI

ATLAS works best with a model on your own computer: install [Ollama](https://ollama.com) and download
a model; ATLAS finds it by itself. For the cloud, press **NVIDIA** or **OpenRouter** on the **AI**
screen; it shows step by step how to get a free key.

- Your key is kept encrypted on your computer and never shown again.
- The **monthly spending limit** starts at 0: free models only, and nothing is ever charged. Raise it
  and paid models open; every request is priced before it is sent, and one that would pass the
  month's limit is not sent.
- Your name, timetable or study history never go to the cloud; only coursework does.
- You can also go on without AI; some features then work by rule or stay off.

## 7. Your data

On the **Data** screen:

- Your data folder is **encrypted**; its key is held for your account on this computer (by Windows,
  the Mac's Keychain or the Linux keyring — the screen says which).
- Set a **recovery password**. Moved to another computer or user account, the folder opens with it
  (ATLAS asks when it starts).
- **A copy outside this computer** — choose a folder on OneDrive, Google Drive or a USB stick and a
  backup password. ATLAS puts an encrypted copy there at once and then every week, keeping the newest
  three. With no copy, or none for a month, your inbox reminds you.
- **Updates** — once a week ATLAS looks for a newer version (this can be turned off). When there is
  one, the download link appears here; install the new Setup over this one and your data stays.

## 8. Troubleshooting

- **"The ATLAS core is not running"** — wait a moment and try again. If it goes on, another program
  or a second copy of ATLAS may be using port 4317.
- **"This data folder is locked to another computer"** — type your recovery password. Without one,
  only the computer that made the folder can open it; restore from a backup instead.
- **The data cannot be opened** — ATLAS offers the newest backup; restoring keeps a copy of the
  current database first.

## 9. Moving to a new computer

1. Install ATLAS on the new computer.
2. On the setup wizard's first screen open **"Moving from another computer? Bring your work"**.
3. Pick the newest `atlas-….atlasbundle` in your backup folder (`ATLAS Backups`) and type the backup password.

## 10. Sync between your computers

Work on any of your computers and the others catch up: Windows, Mac and Linux in any mix, two
separate computers or one computer that starts either Windows or Linux. Open **Data → Your other
computers** on the first one:

1. **A sync passphrase.** Press **Make one for me** (or type your own, at least 12 characters) and
   write it down. Every computer of yours uses the same one; it seals everything that travels, and
   without it nothing can be read — not by the folder, not by GitHub, not by anyone on the network.
2. **How they meet** — one or more:
   - **Directly, on the same network.** At home on the same Wi-Fi the computers find each other and
     swap what changed, with nothing in between. The first time, Windows (or the Mac) asks whether
     ATLAS may use the network: allow it on **private** networks. If they do not find each other
     (some routers keep devices apart), type the other computer's address, shown under the switch.
   - **A shared folder** — OneDrive, Dropbox or Google Drive, a USB stick, a network share. ATLAS makes
     a folder of its own, `ATLAS-sync`, inside the one you choose. Only sealed files go there.
   - **A private GitHub repository.** Make an empty **private** repository and paste its address
     (`https://github.com/you/atlas-sync.git`). Git must be installed and signed in to GitHub once
     (GitHub Desktop or the Git Credential Manager does that). Never put a token in the address.
3. On the other computer, on the setup wizard's first screen open **"Already using ATLAS on another
   computer? Join it"** (or Data → Your other computers if it is already set up), enter the same
   passphrase and the same way, and press **Join**. Your work comes across. Join from a **fresh** ATLAS: a
   computer that set up its own semester first would hold both, two of each (ATLAS asks before that).

The folder and the network are looked at every minute and the repository every 10 minutes, and the
last changes go out when ATLAS closes. **Sync now** does it at once. When two computers changed the
same thing, the newer change wins and the other is kept (the screen counts them).

**Copied the data folder instead?** That works too: the copy notices it is on another computer and
takes an identity of its own, so the two never overwrite each other.

### One computer, two systems (dual boot)

The two systems are two computers to ATLAS, each with its own data folder. Meet them through a
**shared folder on a partition both can open** — exFAT is the simplest (Windows, Linux and the Mac all
read and write it). Or use a cloud folder or a repository, which also works with no shared partition.

- **Windows Fast Startup** leaves the Windows partition locked, and Linux then opens it read-only:
  ATLAS will say it cannot write in the folder. Turn Fast Startup off (Control Panel → Power Options →
  "Choose what the power buttons do"), or keep the folder on an exFAT partition.
- **The clock.** Windows keeps the hardware clock in local time and Linux in UTC, so after switching
  the time can be off by hours until the network corrects it — and the newer change is decided by the
  time. Make them agree: on Linux, `timedatectl set-local-rtc 1`; or on Windows, set
  `RealTimeIsUniversal`. Either is a setting of your system; ATLAS does not change it.
- Before restarting into the other system, wait a minute or press **Sync now**.

### Start when you sign in

**Settings → When you sign in** starts ATLAS by itself — in the background, or with its window — on
Windows, the Mac and Linux. Syncing, the phone and the weekly copy only happen while ATLAS runs.
On Linux it uses the desktop's autostart (GNOME, KDE, Xfce, Cinnamon…); a bare window manager such as
i3, Sway or Hyprland does not read it — start `atlas --background` from its own config instead.

## Privacy

Every place ATLAS connects to, what for and when, is listed in [SECURITY.md](SECURITY.md#what-atlas-connects-to).
Not an official DEÜ application.
