/**
 * Lessons: for each course, the lesson to watch for what the class is on — your favourite
 * teacher's first, with every video they have on the topic — how much of the course each teacher
 * covers, and who else to try.
 *
 * One teacher per topic. A second teacher appears when the first did not land ("Partly" or "Not"),
 * or when asked for; nothing here asks for a test per teacher. A teacher can be set aside for one
 * topic, one course, or everywhere — the narrowest by default, because a teacher who is wrong for
 * one topic is often right for the rest.
 */

import { useCallback, useEffect, useState } from 'react';
import {
  api,
  ApiError,
  type CourseLessonsView,
  type LessonTeacherView,
  type LessonTopicView,
  type LessonVerdict,
  type LessonVideoView,
  type LessonsView,
  type RejectReason,
} from '../api.ts';
import { Card, Empty, Pill } from '../ui.tsx';
import { t as say, tp, serverText, type Key } from '../i18n.ts';

const WHY: Record<NonNullable<LessonTopicView['why']>, Key> = {
  now: 'lessons.why.now',
  next: 'lessons.why.next',
  weak: 'lessons.why.weak',
};

const REASONS: readonly { id: RejectReason; label: Key }[] = [
  { id: 'too_slow', label: 'lessons.reason.too_slow' },
  { id: 'too_fast', label: 'lessons.reason.too_fast' },
  { id: 'too_basic', label: 'lessons.reason.too_basic' },
  { id: 'too_advanced', label: 'lessons.reason.too_advanced' },
  { id: 'not_my_style', label: 'lessons.reason.not_my_style' },
  { id: 'other', label: 'lessons.reason.other' },
];

const isYouTube = (id: string): boolean => /^[A-Za-z0-9_-]{11}$/.test(id);

type Run = (label: string, work: () => Promise<LessonsView | void>, done?: string) => Promise<void>;

export function Lessons({ notify }: { notify: (text: string, danger?: boolean) => void }) {
  const [view, setView] = useState<LessonsView | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [ref, setRef] = useState('');

  const load = useCallback(async () => {
    try {
      setView(await api.lessons());
    } catch (e) {
      notify(e instanceof ApiError ? e.message : say('lessons.couldNotReadLessons'), true);
    }
  }, [notify]);

  useEffect(() => {
    void load();
  }, [load]);

  const run: Run = async (label, work, done) => {
    setBusy(label);
    try {
      const next = await work();
      if (next) setView(next);
      else await load();
      if (done) notify(done);
    } catch (e) {
      notify(e instanceof ApiError ? e.message : say('lessons.thatDidNotWork'), true);
    } finally {
      setBusy(null);
    }
  };

  const add = () =>
    run('Adding…', async () => {
      const next = await api.addFavouriteTeacher(ref.trim());
      setRef('');
      return next;
    }, say('lessons.favouriteAdded'));

  const sync = () =>
    run('Reading…', async () => {
      const r = await api.syncLessons();
      notify(r.line);
      return r.view;
    });

  if (view === null) return <Card title={say('lessons.lessons')}><Empty>{say('lessons.reading')}</Empty></Card>;

  // Courses with something to watch now first; the rest keep the catalogue's order.
  const watchable = (c: CourseLessonsView): number => (c.now.some((t) => t.teachers.length > 0) ? 0 : 1);
  const teachable = view.courses.filter((c) => c.teachable).sort((a, b) => watchable(a) - watchable(b));
  const untaught = view.courses.filter((c) => !c.teachable);

  return (
    <>
      <Card
        title={say('lessons.your_teachers')}
        action={
          <button className="btn sm" disabled={busy !== null} onClick={() => void sync()}>
            {busy ?? say('lessons.read_channels_now')}
          </button>
        }
      >
        <div className="row wrap" style={{ gap: 8, marginBottom: 10 }}>
          {view.favourites.length === 0 && <span className="small muted">{say('lessons.no_favourite_yet_add_the')}</span>}
          {view.favourites.map((f) => (
            <span key={f.channelId} className="pill ok">
              ★ {f.name} · {tp('lessons.videos', f.videos)}
              <button
                className="btn sm ghost"
                style={{ marginLeft: 6, padding: '0 6px' }}
                title={say('lessons.no_longer_a_favourite')}
                onClick={() => void run('…', () => api.setTeacher({ channelId: f.channelId, state: 'known' }))}
              >
                ×
              </button>
            </span>
          ))}
        </div>
        <div className="row wrap" style={{ gap: 8 }}>
          <input
            className="input"
            style={{ flex: 1, minWidth: 220 }}
            placeholder={say('lessons.add_a_favourite_youtube_channel')}
            value={ref}
            onChange={(e) => setRef(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && ref.trim().length > 1) void add();
            }}
          />
          <button className="btn sm primary" disabled={busy !== null || ref.trim().length < 2} onClick={() => void add()}>
            {say('lessons.add')}
          </button>
        </div>
        <p className="small muted" style={{ marginBottom: 0 }}>
          {view.keyReady
            ? say('lessons.youtube_key_on_each_teacher')
            : say('lessons.no_youtube_key_yet_so')}
          {view.lastSync ? ` ${serverText(view.lastSync.line)}` : ''}
        </p>
      </Card>

      {teachable.map((course) => (
        <CourseLessons key={course.courseId} course={course} keyReady={view.keyReady} busy={busy} run={run} notify={notify} reload={load} />
      ))}

      {untaught.length > 0 && (
        <p className="small muted">
          {say('lessons.noChannelCovers', { courses: untaught.map((c) => c.title).join(', ') })}{' '}
          {untaught.map((c) => (
            <button key={c.courseId} className="btn sm ghost" onClick={() => void run('…', () => api.hideLessonCourse(c.courseId, true))}>
              {say('lessons.hide_2', { title: c.title })}
            </button>
          ))}
        </p>
      )}
      {view.hiddenCourses.length > 0 && (
        <p className="small muted">
          {say('lessons.hiddenFrom')}{' '}
          {view.hiddenCourses.map((c) => (
            <button key={c.courseId} className="btn sm ghost" onClick={() => void run('…', () => api.hideLessonCourse(c.courseId, false))}>
              {say('lessons.show', { title: c.title })}</button>
          ))}
        </p>
      )}
      {view.rejected.length > 0 && (
        <p className="small muted">
          {say('lessons.turnedDownEverywhere')}{' '}
          {view.rejected.map((r) => (
            <button key={r.channelId} className="btn sm ghost" onClick={() => void run('…', () => api.setTeacher({ channelId: r.channelId, state: 'known' }))}>
              {r.name}{r.reason ? ` (${r.reason.replace(/_/g, ' ')})` : ''}{say('lessons.bringBackTail')}
            </button>
          ))}
        </p>
      )}
    </>
  );
}

function ReasonPicker({ onPick, onCancel }: { onPick: (reason: RejectReason) => void; onCancel: () => void }) {
  return (
    <select
      className="input"
      defaultValue=""
      onChange={(e) => onPick(e.target.value as RejectReason)}
      onBlur={onCancel}
      autoFocus
    >
      <option value="" disabled>{say('lessons.why_not')}</option>
      {REASONS.map((r) => (
        <option key={r.id} value={r.id}>{say(r.label)}</option>
      ))}
    </select>
  );
}

function CourseLessons({
  course,
  keyReady,
  busy,
  run,
  notify,
  reload,
}: {
  course: CourseLessonsView;
  keyReady: boolean;
  busy: string | null;
  run: Run;
  notify: (text: string, danger?: boolean) => void;
  reload: () => Promise<void>;
}) {
  const [rejecting, setRejecting] = useState<{ channelId: string; scope: 'course' | 'everywhere' } | null>(null);

  const verdict = async (topic: LessonTopicView, video: LessonVideoView, value: LessonVerdict) => {
    try {
      await api.lessonVerdict({ videoId: video.videoId, topicId: topic.topicId, courseId: course.courseId, verdict: value });
      if (value !== 'got_it' && topic.teachers.length > 1) notify(say('lessons.here_is_another_teacher_s'));
      await reload();
    } catch (e) {
      notify(e instanceof ApiError ? e.message : say('lessons.couldNotRecord'), true);
    }
  };

  const setAsideForTopic = (topic: LessonTopicView, teacher: LessonTeacherView, reason: RejectReason) =>
    run('…', () => api.setTeacher({ channelId: teacher.channelId, state: 'rejected', scope: 'topic', topicId: topic.topicId, reason }),
      say('lessons.setAside', { channel: teacher.channel, topic: topic.title }));

  const row = (topic: LessonTopicView, compact: boolean) => (
    <TopicRow
      key={topic.topicId}
      topic={topic}
      compact={compact}
      onVerdict={(v, value) => void verdict(topic, v, value)}
      onSetAside={(teacher, reason) => void setAsideForTopic(topic, teacher, reason)}
    />
  );

  return (
    <Card
      title={`${course.code ? `${course.code} · ` : ''}${course.title}`}
      action={
        <button className="btn sm ghost" title={say('lessons.take_this_course_out_of')} onClick={() => void run('…', () => api.hideLessonCourse(course.courseId, true))}>
          {say('lessons.hide')}
        </button>
      }
    >
      <div className="small muted" style={{ marginBottom: 10 }}>
        {course.coverage.length === 0
          ? say('lessons.no_lesson_videos_placed_on')
          : <>{say('lessons.coversPrefix')}{course.coverage.map((c, i) => (
              <span key={c.channelId}>
                {i > 0 ? ' · ' : ''}
                {c.favourite ? '★ ' : ''}{c.name} <strong>{c.covered}/{c.total}</strong>
              </span>
            ))}{say('lessons.coversWeeksTail')}</>}
      </div>

      {course.now.length > 0 ? (
        <div className="list">{course.now.map((topic) => row(topic, false))}</div>
      ) : (
        <Empty>{say('lessons.nothing_to_watch_for_right')}</Empty>
      )}

      <details style={{ marginTop: 10 }}>
        <summary className="small">{say('lessons.every_week_of_the_course')}</summary>
        <div className="list" style={{ marginTop: 8 }}>{course.topics.map((topic) => row(topic, true))}</div>
      </details>

      {(course.suggestions.length > 0 || keyReady) && (
        <div style={{ marginTop: 14 }}>
          <div className="small" style={{ fontWeight: 600, marginBottom: 6 }}>{say('lessons.try_also')}</div>
          {course.suggestions.map((s) => (
            <div key={s.channelId} className="list-row notice">
              <div className="row wrap">
                <span>
                  <strong>{s.name}</strong>{say('lessons.coversWeeks', { covered: s.covered, total: s.total })}
                  {s.favouritesCover > 0 ? say('lessons.favouritesTail', { covered: s.favouritesCover, total: s.total }) : ''}
                  {s.fills.length > 0 ? say('lessons.fillsTail', { topics: s.fills.slice(0, 3).join(', '), ellipsis: s.fills.length > 3 ? '…' : '' }) : '.'}
                </span>
                <div className="spacer" />
                <button className="btn sm" disabled={busy !== null} onClick={() => void run('…', () => api.setTeacher({ channelId: s.channelId, state: 'favourite' }), say('lessons.favourite', { name: s.name }))}>
                  {say('lessons.make_favourite')}
                </button>
                {rejecting?.channelId === s.channelId ? (
                  <ReasonPicker
                    onCancel={() => setRejecting(null)}
                    onPick={(reason) => {
                      const scope = rejecting.scope;
                      setRejecting(null);
                      void run('…', () => api.setTeacher({ channelId: s.channelId, state: 'rejected', scope, courseId: course.courseId, reason }),
                        scope === 'course' ? say('lessons.notSuggestedForCourse', { title: course.title }) : say('lessons.notSuggestedAnywhere'));
                    }}
                  />
                ) : (
                  <>
                    <button className="btn sm ghost" onClick={() => setRejecting({ channelId: s.channelId, scope: 'course' })}>
                      {say('lessons.not_for_this_course')}
                    </button>
                    <button className="btn sm ghost" onClick={() => setRejecting({ channelId: s.channelId, scope: 'everywhere' })}>
                      {say('lessons.not_anywhere')}
                    </button>
                  </>
                )}
              </div>
            </div>
          ))}
          <button
            className="btn sm ghost"
            disabled={busy !== null || !keyReady}
            title={keyReady ? say('lessons.ask_youtube_for_full_course') : say('lessons.needs_the_youtube_key')}
            onClick={() => void run(say('lessons.looking'), () => api.findTeachers(course.courseId), say('lessons.lookedForMore'))}
          >
            {say('lessons.find_more_teachers')}
          </button>
        </div>
      )}

      {course.setAside.length > 0 && (
        <p className="small muted" style={{ marginBottom: 0 }}>
          {say('lessons.setAsideHere')}{' '}
          {course.setAside.map((b) => (
            <button
              key={`${b.channelId}|${b.topicId ?? ''}`}
              className="btn sm ghost"
              onClick={() =>
                void run('…', () =>
                  api.setTeacher(
                    b.topicId === null
                      ? { channelId: b.channelId, state: 'known', scope: 'course', courseId: course.courseId }
                      : { channelId: b.channelId, state: 'known', scope: 'topic', topicId: b.topicId },
                  ),
                )
              }
            >
              {b.name} {b.topic ? say('lessons.forTopic', { topic: b.topic }) : say('lessons.for_this_course')}{say('lessons.bringBackTail')}
            </button>
          ))}
        </p>
      )}
    </Card>
  );
}

function TopicRow({
  topic,
  compact,
  onVerdict,
  onSetAside,
}: {
  topic: LessonTopicView;
  compact: boolean;
  onVerdict: (video: LessonVideoView, value: LessonVerdict) => void;
  onSetAside: (teacher: LessonTeacherView, reason: RejectReason) => void;
}) {
  const [more, setMore] = useState(false);
  const [asking, setAsking] = useState<string | null>(null);
  const first = topic.teachers[0];
  // A second teacher only when the first did not land, or when asked for.
  const landed = !first || first.videos.every((v) => v.verdict === null || v.verdict === 'got_it');
  const shown = more || !landed ? topic.teachers : topic.teachers.slice(0, 1);

  return (
    <div className="list-row">
      <div className="row wrap" style={{ marginBottom: 4 }}>
        {topic.why && <Pill tone={topic.why === 'weak' ? 'warn' : undefined}>{say(WHY[topic.why])}</Pill>}
        <span className="small muted">{topic.weekNo === null ? '' : say('common.weekN', { n: topic.weekNo })}</span>
        <strong className="small">{topic.title}</strong>
      </div>
      {topic.teachers.length === 0 ? (
        <div className="small muted">{say('lessons.no_lesson_video_for_this')}</div>
      ) : (
        shown.map((teacher, t) => (
          <div key={teacher.channelId} style={{ marginTop: t === 0 ? 0 : 10 }}>
            <div className="row wrap small muted" style={{ marginBottom: 4 }}>
              <span>
                {teacher.favourite ? '★ ' : ''}<strong>{teacher.channel}</strong>
                {teacher.videos.length > 1 ? say('lessons.videosOnThis', { n: teacher.videos.length }) : ''}
                {t > 0 ? say('lessons.another_teacher_2') : ''}
              </span>
              <div className="spacer" />
              {asking === teacher.channelId ? (
                <ReasonPicker onCancel={() => setAsking(null)} onPick={(reason) => { setAsking(null); onSetAside(teacher, reason); }} />
              ) : (
                <button className="btn sm ghost" title={say('lessons.only_for_this_topic_the')} onClick={() => setAsking(teacher.channelId)}>
                  {say('lessons.not_for_this_topic')}
                </button>
              )}
            </div>
            {teacher.videos.map((v) => (
              <div key={v.videoId} className="row wrap" style={{ gap: 8, marginTop: 4 }}>
                {!compact && isYouTube(v.videoId) && (
                  <img src={`https://i.ytimg.com/vi/${v.videoId}/mqdefault.jpg`} alt="" width={96} height={54} style={{ borderRadius: 6, objectFit: 'cover' }} />
                )}
                <div style={{ flex: 1, minWidth: 0 }}>
                  <a href={v.url} target="_blank" rel="noreferrer noopener">{v.title}</a>
                  {v.minutes !== null && <div className="small muted">{say('lessons.min', { minutes: v.minutes })}</div>}
                </div>
                <div className="row" style={{ gap: 4 }}>
                  {(['got_it', 'partly', 'not'] as const).map((value) => (
                    <button
                      key={value}
                      className={`btn sm${v.verdict === value ? ' primary' : ' ghost'}`}
                      title={say('lessons.after_watching')}
                      onClick={() => onVerdict(v, value)}
                    >
                      {value === 'got_it' ? say('lessons.got_it') : value === 'partly' ? say('lessons.partly') : say('lessons.not')}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        ))
      )}
      {landed && topic.teachers.length > 1 && !more && (
        <button className="btn sm ghost" style={{ marginTop: 4 }} onClick={() => setMore(true)}>
          {say('lessons.another_teacher')}
        </button>
      )}
    </div>
  );
}
