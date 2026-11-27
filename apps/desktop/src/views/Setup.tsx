import { useState } from 'react';
import { api, ApiError } from '../api.ts';

/**
 * First-run wizard.
 *
 * Deliberately short. The only things ATLAS genuinely cannot work without are: who you are,
 * when the term runs (the anchor every academic-week calculation counts from), and one course
 * with something in it. Everything else — exam dates included — can arrive later (§34).
 */
export function Setup({ onDone, notify }: { onDone: () => void; notify: (t: string, danger?: boolean) => void }) {
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);

  const [name, setName] = useState('');
  const [timeZone] = useState(Intl.DateTimeFormat().resolvedOptions().timeZone);
  const [capacity, setCapacity] = useState(180);

  const [university, setUniversity] = useState('');
  const [termName, setTermName] = useState('Fall 2026');
  const [termKind, setTermKind] = useState('fall');
  const [startsOn, setStartsOn] = useState('');
  const [endsOn, setEndsOn] = useState('');

  const [courseTitle, setCourseTitle] = useState('');
  const [courseCode, setCourseCode] = useState('');
  const [ects, setEcts] = useState(6);
  const [topics, setTopics] = useState('');

  const fail = (e: unknown) => {
    notify(e instanceof ApiError ? e.message : String(e), true);
    setBusy(false);
  };

  const saveProfile = async () => {
    setBusy(true);
    try {
      await api.saveProfile({
        displayName: name.trim() || 'Student',
        timeZone,
        dailyCapacityMin: capacity,
        prepMinutes: 45,
        bufferMinutes: 10,
      });
      setStep(1);
      setBusy(false);
    } catch (e) { fail(e); }
  };

  const saveTerm = async () => {
    if (!startsOn || !endsOn) return notify('Both term dates are required.', true);
    if (endsOn < startsOn) return notify('The term cannot end before it starts.', true);
    setBusy(true);
    try {
      await api.saveTerm({
        name: termName.trim() || 'Term',
        kind: termKind,
        startsOn,
        endsOn,
        week1StartsOn: startsOn,
        ...(university.trim() ? { institutionName: university.trim() } : {}),
      });
      setStep(2);
      setBusy(false);
    } catch (e) { fail(e); }
  };

  const saveCourse = async () => {
    if (!courseTitle.trim()) return notify('The course needs a title.', true);
    setBusy(true);
    try {
      const { id: courseId } = await api.createCourse({
        title: courseTitle.trim(),
        priorityWeight: 1,
        ...(courseCode.trim() ? { code: courseCode.trim().toUpperCase() } : {}),
        ...(ects ? { ects } : {}),
      });

      // One topic per line; a leading "3." or "Week 3:" sets the week, because that is how
      // syllabi are actually written and retyping it would be tedious.
      const lines = topics.split('\n').map((l) => l.trim()).filter(Boolean);
      let week = 1;
      for (const line of lines) {
        const match = /^(?:week\s*)?(\d{1,2})\s*[.):-]\s*(.+)$/i.exec(line);
        const title = match ? match[2]!.trim() : line;
        const weekNo = match ? Number(match[1]) : week;
        await api.addTopic(courseId, { title, weekNo });
        week = weekNo + 1;
      }

      notify(`${courseTitle.trim()} added${lines.length ? ` with ${lines.length} topics` : ''}.`);
      onDone();
    } catch (e) { fail(e); }
  };

  return (
    <div className="center-screen">
      <div className="setup">
        <div className="steps">
          {[0, 1, 2].map((i) => <i key={i} className={i <= step ? 'on' : ''} />)}
        </div>

        <div className="card">
          {step === 0 && (
            <>
              <h1>Welcome to ATLAS</h1>
              <p className="muted small" style={{ marginTop: 6 }}>
                Everything stays on this machine. Three short steps and you are set up.
              </p>
              <div className="grid" style={{ marginTop: 18 }}>
                <label className="field">
                  Your name
                  <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Student" autoFocus maxLength={120} />
                </label>
                <label className="field">
                  Realistic study minutes per day
                  <input type="number" min={15} max={960} value={capacity}
                         onChange={(e) => setCapacity(Number(e.target.value))} />
                  <span className="small" style={{ color: 'var(--dim)' }}>
                    Used only to size the day. Success is measured by outcomes, never by time spent.
                  </span>
                </label>
                <label className="field">
                  Time zone
                  <input value={timeZone} readOnly />
                </label>
              </div>
              <div className="row" style={{ marginTop: 20 }}>
                <div className="spacer" />
                <button className="btn primary" onClick={() => void saveProfile()} disabled={busy}>Continue</button>
              </div>
            </>
          )}

          {step === 1 && (
            <>
              <h1>Your term</h1>
              <p className="muted small" style={{ marginTop: 6 }}>
                ATLAS works out which academic week you are in from these dates, so you never have to tell it.
              </p>
              <div className="grid cols-2" style={{ marginTop: 18 }}>
                <label className="field">
                  University <span style={{ color: 'var(--dim)' }}>(optional)</span>
                  <input value={university} onChange={(e) => setUniversity(e.target.value)} maxLength={200} />
                </label>
                <label className="field">
                  Term name
                  <input value={termName} onChange={(e) => setTermName(e.target.value)} maxLength={120} />
                </label>
                <label className="field">
                  Term type
                  <select value={termKind} onChange={(e) => setTermKind(e.target.value)}>
                    <option value="fall">Fall</option>
                    <option value="spring">Spring</option>
                    <option value="summer">Summer</option>
                    <option value="winter">Winter</option>
                  </select>
                </label>
                <div />
                <label className="field">
                  First day of teaching
                  <input type="date" value={startsOn} onChange={(e) => setStartsOn(e.target.value)} />
                </label>
                <label className="field">
                  Last day of term
                  <input type="date" value={endsOn} onChange={(e) => setEndsOn(e.target.value)} />
                </label>
              </div>
              <div className="row" style={{ marginTop: 20 }}>
                <button className="btn ghost" onClick={() => setStep(0)}>Back</button>
                <div className="spacer" />
                <button className="btn primary" onClick={() => void saveTerm()} disabled={busy}>Continue</button>
              </div>
            </>
          )}

          {step === 2 && (
            <>
              <h1>Your first course</h1>
              <p className="muted small" style={{ marginTop: 6 }}>
                You can add more later. Exam dates are not needed now — add them whenever you find out.
              </p>
              <div className="grid cols-2" style={{ marginTop: 18 }}>
                <label className="field">
                  Course title
                  <input value={courseTitle} onChange={(e) => setCourseTitle(e.target.value)}
                         placeholder="Calculus I" autoFocus maxLength={200} />
                </label>
                <label className="field">
                  Course code <span style={{ color: 'var(--dim)' }}>(optional)</span>
                  <input value={courseCode} onChange={(e) => setCourseCode(e.target.value)}
                         placeholder="MATH101" maxLength={40} />
                </label>
                <label className="field">
                  ECTS
                  <input type="number" min={0} max={60} value={ects} onChange={(e) => setEcts(Number(e.target.value))} />
                </label>
              </div>
              <label className="field" style={{ marginTop: 14 }}>
                Topics, one per line
                <textarea rows={7} value={topics} onChange={(e) => setTopics(e.target.value)}
                          placeholder={'1. Functions\n2. Limits\n3. Derivatives\n4. Chain Rule'} />
                <span className="small" style={{ color: 'var(--dim)' }}>
                  A leading number sets the syllabus week. Paste straight from your syllabus.
                </span>
              </label>
              <div className="row" style={{ marginTop: 20 }}>
                <button className="btn ghost" onClick={() => setStep(1)}>Back</button>
                <div className="spacer" />
                <button className="btn primary" onClick={() => void saveCourse()} disabled={busy}>
                  {busy ? 'Setting up…' : 'Finish'}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
