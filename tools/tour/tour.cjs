/**
 * The ATLAS tour, recorded from ATLAS itself.
 *
 * Run with Electron (tools/tour/make.cmd does it). It opens the real application at
 * http://127.0.0.1:4317 in a window the size of a laptop screen, walks through every screen the way
 * a person would — the sidebar, the tabs, Ctrl+K — and photographs each moment. Then it opens the
 * real phone application at /mobile/, holding the data a paired phone would hold (built by
 * phone-data.mts from the same database), and does the same at phone size.
 *
 * Nothing is drawn into the application. The pointer, the captions and the phone's frame are
 * painted afterwards, on a separate canvas, around the untouched screenshots — so what the video
 * shows is exactly what ATLAS shows.
 *
 * It only looks. It never rates a card, starts a paper, turns a page of a reading or marks
 * anything read: those would change the student's record.
 *
 * Output: tour/frames/*.png and tour/frames.txt (an ffmpeg concat list with each frame's duration).
 */

const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { SHOTS } = require('./script.cjs');

const ORIGIN = 'http://127.0.0.1:4317';
const OUT = path.resolve(__dirname, '../../tour');
const FRAMES = path.join(OUT, 'frames');
const W = 1440;
const H = 900;
const BAR = 132;
const PHONE_W = 390;
const PHONE_H = 844;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- frames ----------------------------------------------------------------------------------------

let frameNo = 0;
const list = [];
async function emit(dataUrl, seconds) {
  frameNo++;
  const name = `${String(frameNo).padStart(5, '0')}.png`;
  fs.writeFileSync(path.join(FRAMES, name), Buffer.from(dataUrl.split(',')[1], 'base64'));
  list.push({ name, seconds });
}

// --- the composer: a hidden canvas that puts pointer, caption and frame around a screenshot ------

const COMPOSER = `<!doctype html><meta charset="utf-8"><body style="margin:0;background:#000">
<canvas id="c" width="${W}" height="${H + BAR}"></canvas>
<script>
const c = document.getElementById('c'); const g = c.getContext('2d');
let shot = null;
function load(url) { return new Promise((res) => { const i = new Image(); i.onload = () => { shot = i; res(); }; i.src = url; }); }
function wrap(text, max, font) {
  g.font = font; const words = text.split(' '); const lines = []; let line = '';
  for (const w of words) { const t = line ? line + ' ' + w : w; if (g.measureText(t).width > max && line) { lines.push(line); line = w; } else line = t; }
  if (line) lines.push(line); return lines;
}
function bar(title, caption, step) {
  g.fillStyle = '#0b0d12'; g.fillRect(0, ${H}, ${W}, ${BAR});
  g.fillStyle = '#5b8cff'; g.fillRect(0, ${H}, ${W}, 3);
  g.textBaseline = 'top';
  if (title) { g.font = '600 15px "Segoe UI", sans-serif'; g.fillStyle = '#7fa6ff'; g.fillText(title.toUpperCase(), 40, ${H} + 18); }
  if (step) { g.font = '13px "Segoe UI", sans-serif'; g.fillStyle = '#6b7385'; const w = g.measureText(step).width; g.fillText(step, ${W} - 40 - w, ${H} + 19); }
  const lines = wrap(caption || '', ${W} - 80, '22px "Segoe UI", sans-serif').slice(0, 3);
  g.fillStyle = '#eef1f7'; g.font = '22px "Segoe UI", sans-serif';
  lines.forEach((l, i) => g.fillText(l, 40, ${H} + 46 + i * 29));
}
function pointer(x, y, ring) {
  if (ring) { g.beginPath(); g.arc(x, y, ring, 0, Math.PI * 2); g.strokeStyle = 'rgba(255,209,102,0.95)'; g.lineWidth = 4; g.stroke(); g.fillStyle = 'rgba(255,209,102,0.25)'; g.fill(); }
  g.save(); g.translate(x, y); g.beginPath(); g.moveTo(0, 0); g.lineTo(0, 24); g.lineTo(6.5, 18.5); g.lineTo(11, 28); g.lineTo(15, 26); g.lineTo(10.5, 17); g.lineTo(18, 17); g.closePath();
  g.fillStyle = '#ffffff'; g.fill(); g.strokeStyle = '#000'; g.lineWidth = 1.6; g.stroke(); g.restore();
}
function phoneFrame() {
  g.fillStyle = '#05070b'; g.fillRect(0, 0, ${W}, ${H});
  const s = Math.min(1, (${H} - 40) / (${PHONE_H} + 28)); const pw = ${PHONE_W} * s, ph = ${PHONE_H} * s;
  const x = (${W} - pw) / 2, y = (${H} - ph) / 2;
  g.fillStyle = '#1a1d26'; g.beginPath(); g.roundRect(x - 14, y - 14, pw + 28, ph + 28, 46); g.fill();
  g.strokeStyle = '#2c3242'; g.lineWidth = 2; g.stroke();
  g.save(); g.beginPath(); g.roundRect(x, y, pw, ph, 34); g.clip(); g.drawImage(shot, x, y, pw, ph); g.restore();
  return { x, y, s };
}
window.compose = (o) => {
  g.clearRect(0, 0, ${W}, ${H + BAR});
  if (o.card) {
    g.fillStyle = '#0b0d12'; g.fillRect(0, 0, ${W}, ${H + BAR});
    g.textBaseline = 'top'; g.fillStyle = '#5b8cff'; g.font = '700 64px "Segoe UI", sans-serif'; g.fillText('ATLAS', 120, 200);
    g.fillStyle = '#eef1f7'; g.font = '34px "Segoe UI", sans-serif'; g.fillText(o.card.title, 120, 290);
    g.fillStyle = '#98a0b3'; g.font = '22px "Segoe UI", sans-serif';
    o.card.lines.forEach((l, i) => g.fillText(l, 120, 370 + i * 36));
    return c.toDataURL('image/png');
  }
  let at = { x: 0, y: 0, s: 1 };
  if (o.phone) at = phoneFrame(); else g.drawImage(shot, 0, 0, ${W}, ${H});
  bar(o.title, o.caption, o.step);
  if (o.pointer) pointer(at.x + o.pointer.x * at.s, at.y + o.pointer.y * at.s, o.ring || 0);
  return c.toDataURL('image/png');
};
window.load = load;
</script>`;

// --- page helpers, injected into the page under tour (they only read and click) ---------------------

const HELPERS = `(() => {
  if (window.__tour) return true;
  const visible = (el) => { const r = el.getBoundingClientRect(); return (el.offsetParent !== null || getComputedStyle(el).position === 'fixed') && r.width > 0 && r.height > 0; };
  const norm = (s) => (s || '').replace(/\\s+/g, ' ').trim();
  window.__tour = {
    find(text, scope, exact) {
      const sel = scope || 'button, a, [role=tab], .nav-item, .then-step, .list-row, .note-row, .library-chip, .choice, .menu-item, summary, label.btn';
      const all = [...document.querySelectorAll(sel)].filter(visible);
      const want = norm(text).toLowerCase();
      return all.find((el) => (exact ? norm(el.innerText).toLowerCase() === want : norm(el.innerText).toLowerCase().startsWith(want))) || null;
    },
    scroller() {
      const m = document.querySelector('.main') || document.querySelector('main.screen') || document.scrollingElement;
      return m && m.scrollHeight > m.clientHeight + 4 ? m : document.scrollingElement;
    },
  };
  return true;
})()`;

// --- the run ----------------------------------------------------------------------------------------

let composer;
let desk;
let phone;
let win; // the window being filmed
let mode = 'desk';
let title = '';
let caption = '';
let step = '';
let pointer = { x: W / 2, y: H / 2 };
let lastShot = null;

const js = (code) => win.webContents.executeJavaScript(code, true).catch((e) => { throw new Error('in page: ' + code.slice(0, 160) + ' — ' + e.message); });
const painted = () => js('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))');

async function shoot() {
  await painted();
  const image = await win.webContents.capturePage();
  lastShot = image.toDataURL();
  await composer.webContents.executeJavaScript(`load(${JSON.stringify(lastShot)})`);
}

async function frame(seconds, extra = {}) {
  const o = { phone: mode === 'phone', title, caption, step, pointer, ...extra };
  const url = await composer.webContents.executeJavaScript(`compose(${JSON.stringify(o)})`);
  await emit(url, seconds);
}

const readTime = (text) => Math.min(10, Math.max(3.2, 1.6 + text.length / 17));

async function moveTo(x, y) {
  const from = { ...pointer };
  const n = 14;
  for (let i = 1; i <= n; i++) {
    const t = i / n;
    const e = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
    pointer = { x: from.x + (x - from.x) * e, y: from.y + (y - from.y) * e };
    await frame(1 / 30);
  }
}

async function locate(text, scope, exact) {
  await js(HELPERS);
  return js(`(() => { const el = window.__tour.find(${JSON.stringify(text)}, ${JSON.stringify(scope || null)}, ${!!exact});
    if (!el) return null; const r = el.getBoundingClientRect();
    return { x: r.left + Math.min(r.width / 2, 60), y: r.top + r.height / 2, top: r.top, bottom: r.bottom, h: window.innerHeight }; })()`);
}

async function scrollBy(delta, ms = 1200) {
  await js(HELPERS);
  const start = await js('window.__tour.scroller().scrollTop');
  const max = await js('(() => { const s = window.__tour.scroller(); return s.scrollHeight - s.clientHeight; })()');
  const end = Math.max(0, Math.min(max, start + delta));
  if (Math.abs(end - start) < 2) return;
  const n = Math.max(6, Math.round(ms / 50));
  for (let i = 1; i <= n; i++) {
    const t = i / n;
    const e = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
    await js(`window.__tour.scroller().scrollTop = ${start + (end - start) * e}`);
    await shoot();
    await frame(0.05);
  }
}

async function click(text, { scope, exact, wait = 1500, optional = false } = {}) {
  let at = await locate(text, scope, exact);
  if (at && (at.top < 60 || at.bottom > at.h - 40)) {
    await scrollBy(at.top - at.h * 0.4, 700);
    at = await locate(text, scope, exact);
  }
  if (!at) {
    if (optional) return false;
    throw new Error(`not on screen: ${text}`);
  }
  await moveTo(at.x, at.y);
  for (const ring of [8, 16, 22]) await frame(1 / 30, { ring });
  await js(`window.__tour.find(${JSON.stringify(text)}, ${JSON.stringify(scope || null)}, ${!!exact}).click()`);
  await sleep(wait);
  await shoot();
  await frame(0.4);
  return true;
}

async function key(keyCode, modifiers = []) {
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
  if (keyCode.length === 1 || keyCode === 'Space') win.webContents.sendInputEvent({ type: 'char', keyCode: keyCode === 'Space' ? ' ' : keyCode, modifiers });
  win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
  await sleep(250);
}

async function type(text) {
  for (const ch of text) {
    win.webContents.sendInputEvent({ type: 'char', keyCode: ch });
    await sleep(70);
    await shoot();
    await frame(0.07);
  }
}

const GROUPS = {
  Today: 'My day', Day: 'My day', Calendar: 'My day', Focus: 'My day',
  Study: 'Learn', Play: 'Learn', Cards: 'Learn', Practice: 'Learn', Notes: 'Learn', Prepare: 'Learn', Gym: 'Learn', Coach: 'Learn', 'Knowledge map': 'Learn',
  Courses: 'Courses & exams', Exams: 'Courses & exams', 'Possible exam': 'Courses & exams', Progress: 'Courses & exams',
  Library: 'Find & add', Discover: 'Find & add',
  Inbox: 'This computer', Phone: 'This computer', 'Data safety': 'This computer',
};

async function nav(label) {
  await js(HELPERS);
  const there = await js(`!![...document.querySelectorAll('.nav-item')].find((b) => b.querySelector('span').textContent === ${JSON.stringify(label)})`);
  if (!there) {
    const g = JSON.stringify(GROUPS[label]);
    const findHead = `[...document.querySelectorAll('.nav-group-head')].find((h) => [...h.querySelectorAll('span')].some((sp) => sp.textContent === ${g}))`;
    const head = await js(`(() => { const r = ${findHead}.getBoundingClientRect(); return { x: r.left + 50, y: r.top + r.height / 2 }; })()`);
    await moveTo(head.x, head.y);
    for (const ring of [8, 16, 22]) await frame(1 / 30, { ring });
    await js(`${findHead}.click()`);
    await sleep(400);
    await shoot();
    await frame(0.3);
  }
  const at = await js(`(() => { const b = [...document.querySelectorAll('.nav-item')].find((b) => b.querySelector('span').textContent === ${JSON.stringify(label)});
    const r = b.getBoundingClientRect(); return { x: r.left + 40, y: r.top + r.height / 2 }; })()`);
  await moveTo(at.x, at.y);
  for (const ring of [8, 16, 22]) await frame(1 / 30, { ring });
  await js(`[...document.querySelectorAll('.nav-item')].find((b) => b.querySelector('span').textContent === ${JSON.stringify(label)}).click()`);
  await sleep(2200);
  await js(`(() => { const s = document.querySelector('.main'); if (s) s.scrollTop = 0; })()`);
  await shoot();
  await frame(0.4);
}

async function phoneMenu(label) {
  await click('☰', { scope: '.menu-fab', wait: 500 });
  await click(label, { scope: '.menu-item', wait: 1600 });
}

async function run() {
  fs.rmSync(FRAMES, { recursive: true, force: true });
  fs.mkdirSync(FRAMES, { recursive: true });

  composer = new BrowserWindow({ show: false, width: W, height: H + BAR, webPreferences: { offscreen: false } });
  composer.webContents.on('console-message', (e) => console.log('composer:', e.message || e));
  await composer.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(COMPOSER)}`);

  const part = 'persist:atlas-tour';
  await session.fromPartition(part).clearStorageData();
  desk = new BrowserWindow({ width: W, height: H, useContentSize: true, x: 0, y: 0, backgroundColor: '#0b0d12', webPreferences: { partition: part, sandbox: true, contextIsolation: true, offscreen: true } });
  desk.webContents.setFrameRate(30);
  await desk.loadURL(ORIGIN);
  win = desk;
  await sleep(3500);
  await shoot();
  const size = (await win.webContents.capturePage()).getSize();
  console.log('desk capture size', size.width, size.height);

  // TOUR_PHONE_PEEK=Calendar,Exams: the same on the phone, by the names in its menu.
  if (process.env.TOUR_PHONE_PEEK) {
    await startPhone(part);
    for (const label of process.env.TOUR_PHONE_PEEK.split(',')) {
      await phoneMenu(label.trim());
      await sleep(1500);
      const image = await win.webContents.capturePage();
      fs.writeFileSync(path.join(OUT, `peek-phone-${label.trim().replace(/\W+/g, '-')}.png`), image.toPNG());
    }
    return;
  }

  // TOUR_PEEK=Cards,Exams: just a screenshot of each named screen, for checking the look.
  if (process.env.TOUR_PEEK) {
    for (const label of process.env.TOUR_PEEK.split(',')) {
      await nav(label.trim());
      await sleep(1200);
      const image = await win.webContents.capturePage();
      fs.writeFileSync(path.join(OUT, `peek-${label.trim().replace(/W+/g, '-')}.png`), image.toPNG());
    }
    return;
  }

  const total = SHOTS.filter((s) => s.title).length;
  let section = 0;
  const only = process.env.TOUR_ONLY ? process.env.TOUR_ONLY.split(",").map(Number) : null;
  for (const s of only ? SHOTS.filter((_, i) => only[0] <= i && i <= only[1]) : SHOTS) {
    if (s.card) {
      await frame(s.seconds || 5, { card: s.card });
      continue;
    }
    if (s.phoneStart) {
      await startPhone(part);
      continue;
    }
    if (s.title) {
      section++;
      title = s.title;
      step = `${section} / ${total}`;
    }
    if (s.nav) await nav(s.nav);
    if (s.menu) await phoneMenu(s.menu);
    if (s.click !== undefined) await click(s.click, s.opts || {});
    if (s.key) {
      await key(s.key, s.mods || []);
      await sleep(s.wait || 600);
      await shoot();
      await frame(0.3);
    }
    if (s.type) await type(s.type);
    if (s.js) {
      await js(s.js);
      await sleep(s.wait || 800);
      await shoot();
    }
    if (s.say !== undefined) {
      caption = s.say;
      if (!lastShot) await shoot();
      await frame(s.hold || readTime(s.say));
    }
    if (s.scrollTo) {
      const at = await locate(s.scrollTo, s.scope || 'section, h1, h2, h3, h4, div, strong', false);
      if (at) await scrollBy(at.top - 90, s.ms || 1500);
      else console.warn('scrollTo: not found', s.scrollTo);
    }
    if (s.scroll) await scrollBy(s.scroll, s.ms || Math.min(2600, Math.abs(s.scroll) * 2.2));
    if (s.pause) await frame(s.pause);
  }

  const lines = [];
  for (const f of list) lines.push(`file 'frames/${f.name}'`, `duration ${f.seconds.toFixed(4)}`);
  lines.push(`file 'frames/${list[list.length - 1].name}'`);
  fs.writeFileSync(path.join(OUT, 'frames.txt'), lines.join('\n'));
  const seconds = list.reduce((s, f) => s + f.seconds, 0);
  console.log(`${list.length} frames, ${Math.round(seconds)} s`);
}

/** The phone application, holding what a paired phone holds. */
async function startPhone(part) {
  const data = JSON.parse(fs.readFileSync(path.join(OUT, 'phone-data.json'), 'utf8'));
  const now = new Date().toISOString();
  const at = (d) => ({ at: now, data: d });
  const cache = { courses: at(data.courses), coach: at(data.coach), reflex: at(data.reflex), lessons: at(data.lessons), puzzles: at(data.puzzles) };
  if (data.calendar) cache['calendar:this-week'] = at(data.calendar);
  for (const [kind, feed] of Object.entries(data.finds)) if (feed) cache[`finds:${kind}`] = at(feed);
  // The desk's screens the phone reaches through its door: what they last said, from the running desk.
  try {
    const { token } = await (await fetch(`${ORIGIN}/api/session`)).json();
    const get = async (path) => (await fetch(`${ORIGIN}${path}`, { headers: { 'x-atlas-token': token } })).json();
    const desk = {
      'web-graph': '/api/web-graph', prepare: '/api/prepare', assessments: '/api/assessments', 'desk-courses': '/api/courses',
      predictions: '/api/predictions', achievements: '/api/achievements', dashboard: '/api/dashboard', inbox: '/api/notifications',
    };
    for (const [key, path] of Object.entries(desk)) cache[key] = at(await get(path));
  } catch (e) {
    console.warn('desk screens not cached for the phone:', e && e.message);
  }
  const phoneState = {
    // An address that does not answer: the phone is away from home, showing what it last heard.
    desk: { url: 'http://10.255.255.1:4317', token: 'tour', deviceName: 'Phone', pairedAt: now },
    bundle: data.bundle,
    fetchedAt: now,
    cache,
  };
  phone = new BrowserWindow({ width: PHONE_W, height: PHONE_H, useContentSize: true, x: 40, y: 20, backgroundColor: '#0b0e14', webPreferences: { partition: part, sandbox: true, contextIsolation: true, offscreen: true } });
  phone.webContents.setFrameRate(30);
  await phone.loadURL(`${ORIGIN}/mobile/`);
  await phone.webContents.executeJavaScript(`(() => {
    localStorage.setItem('atlas.phone.v1', ${JSON.stringify(JSON.stringify(phoneState))});
    localStorage.setItem('atlas.phone.cards.v1', ${JSON.stringify(JSON.stringify({ cards: data.cards.cards, fetchedAt: now, newPerDay: data.cards.newPerDay, queue: [], newSeen: {} }))});
    localStorage.setItem('atlas.phone.practice.v1', ${JSON.stringify(JSON.stringify({ pack: data.practice, recall: data.recall, grades: data.grades, fetchedAt: now, queue: [], marked: {} }))});
    return true; })()`);
  await phone.loadURL(`${ORIGIN}/mobile/`);
  await sleep(4500);
  win = phone;
  mode = 'phone';
  pointer = { x: PHONE_W / 2, y: PHONE_H * 0.7 };
  await shoot();
}

app.whenReady().then(async () => {
  try {
    await run();
  } catch (e) {
    console.error('tour failed:', e && e.stack ? e.stack : e);
    process.exitCode = 1;
  }
  app.quit();
});
