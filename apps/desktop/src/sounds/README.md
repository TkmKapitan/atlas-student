# Sounds

The five short sounds the client plays (see `../sound.ts` for when, and why never for a wrong answer).

| File | When | What it is |
| --- | --- | --- |
| `right.ogg` | a right answer (in Study, Bites, Games and Gym drills; higher with each one in a row), a problem ticked off on paper | a soft rising figure on a felt piano, 0.7 s |
| `partly.ogg` | half right (an answer, a sentence of your own nearly right, a reading partly understood) | one soft plucked note, 1.2 s |
| `done.ogg` | a lesson finished, a check passed, a game round or a Gym drill over, a reading all understood, a focus session ended, the paper target reached | a quick rising major arpeggio on a felt piano, 1.2 s |
| `tick.ogg` | a card put away | a soft tick, 0.04 s |
| `notify.ogg` | a break is over | a bright rising figure on a kalimba, 0.8 s — set apart from the rest, to be heard from across the room |

Made for ATLAS with [earshot](https://github.com/Leonxlnx/earshot) 1.0.0 (`earshot make --spec`, levelled
together at −21 to −26 LUFS). earshot's licence says what it renders belongs to whoever rendered it, free for any
use; its instrument notes are modelled on public-domain (CC0) recordings credited in earshot's own `CREDITS.md`
files. These files are released with the rest of ATLAS under its licence.

Each was heard by earshot's listening models (`earshot describe`) before it went in: right, done and notify read
clearly as a success chime or a kalimba note, tick as a soft key click, partly as a plucked note. The first break
sound (a low felt-piano phrase) read as sad piano music and was replaced.
