# ATLAS — CROSS-DEVICE SYNC

## The question

Two options were on the table:

- **A.** A hosted web panel — rent a server, buy a domain, everyone connects to it.
- **B.** Separate desktop and phone apps, syncing through GitHub, encrypted.

## The recommendation: B, but not the naive version of it

**A is rejected**, and not on cost. It inverts the one principle the whole system is built on.

| | Hosted panel |
|---|---|
| Source of truth | moves to a rented box; you no longer own your own memory |
| Attack surface | localhost-only with zero open ports → an internet-facing service holding a complete academic history |
| Operations | TLS, patching, auth, backups of the server, DDoS — you become a sysadmin for your own homework |
| **Local AI** | **dies.** The graphics card is in the student's room. A VPS cannot reach it, so either local inference goes away and every token is paid for, or you build a tunnel home — more complexity than the sync you were avoiding |
| Offline | gone |
| Cost | forever |

The one thing a hosted panel genuinely wins is convenience on a borrowed computer. That is not
worth the other five rows.

**B is right in shape, wrong in the obvious implementation.** Pushing `atlas.db` to git is the
version everybody tries first, and it fails:

- git stores a full copy of a changed binary on every push — a multi-megabyte database synced
  daily bloats the repository within weeks
- two devices both editing produces a binary conflict git cannot merge
- resolving that conflict means picking one side and **losing the other device's work**

## What to build instead: sync the event log, not the database

ATLAS already has the right primitive and it was not put there for this. Every write emits a row
into an append-only `event_log` with a monotonic `seq`. That is an operation log — precisely the
thing distributed systems replicate.

So sync is not "copy the file". It is:

```
  Desktop            remote (dumb, untrusted)            Phone
  seq 1..500  ──push encrypted batch 381..500──▶  ┐
                                                   │
              ◀──pull encrypted batch 381..420───  ┘  seq 1..380 + own 381..420
  merge                                              merge
```

Each device pushes what the remote lacks and pulls what it lacks, then merges. Because the
transport only ever carries **client-side-encrypted** batches, it can be anything: a private
GitHub repo, a OneDrive folder, a USB stick, S3. The remote is deliberately stupid and never
trusted — it holds ciphertext and nothing else.

That also means the choice of GitHub is not architectural. It is one adapter behind an interface,
and swapping it later costs one file.

### Why rows travel alongside events

An event says *what changed*; it does not carry enough to rebuild a row on a machine that never
saw it. So a batch carries both:

- **rows** — the current state of every entity touched in the seq range, which is what actually
  reconstructs the data
- **events** — the audit trail for that range, so history and the "why did mastery drop?" record
  survive the move rather than being flattened into current state

### Conflicts

Per entity, newest `updated_at` wins, with the device id as a deterministic tiebreak so both
sides independently reach the same answer. Crucially the losing version is **not discarded** —
it stays in the event log and is recorded in `sync_conflict`, so the student can see that two
devices disagreed and what was chosen. Silent loss is the failure mode worth engineering against;
last-writer-wins is only acceptable because nothing is actually thrown away.

Study data makes this easy: attempts and events are append-only and never conflict. The only rows
two devices realistically edit at once are course settings and task state.

## Device plan

| Stage | Desktop | Phone |
|---|---|---|
| **Now** | full core + client | reaches the desktop core over LAN (or Tailscale); no new code, but the desktop must be awake |
| **Next** | unchanged | PWA with its own local store, syncing through the same protocol — works fully offline, on a train, with the desktop switched off |
| **Later** | Tauri/Electron packaging | Capacitor wrapper for real alarms and background sync |

The phone needing its own local store is the real cost of local-first, and it is worth paying:
the kernel is pure TypeScript with no Node dependencies, so the engines run unchanged in a
browser. Only the storage adapter has to be written twice — SQLite on the desktop, IndexedDB on
the phone — behind the repository interface that already exists.

## Security properties

- The passphrase never leaves the device. Batches are AES-256-GCM with a scrypt-derived key, the
  same construction as the export bundle.
- GitHub sees filenames and ciphertext sizes. It cannot read a course name, a grade, or a
  timestamp of study.
- A tampered batch fails its auth tag and is refused, not merged.
- A device that loses its passphrase loses its sync history — the same trade the encrypted export
  makes, stated plainly rather than hidden.

## What this gives you for free

An encrypted, versioned, off-site copy of the student model, updated every time you sync. That is
the backup story and the sync story solved by the same mechanism — which is the main reason to
prefer it over a hosted panel that would have needed its own separate backup strategy anyway.
