/* global window, document, location */
// The recovery-password window: one field, two buttons, in the computer's language.

/** @typedef {{ submit(password: string): Promise<{ ok: boolean; message: string } | null>; cancel(): void }} Bridge */

const TEXT = {
  en: {
    title: 'This data folder is locked to another computer',
    body: 'It was moved here from another computer or Windows user. Type the recovery password you set on the Data page; this computer will then open it by itself.',
    placeholder: 'Recovery password',
    open: 'Unlock',
    cancel: 'Quit',
    working: 'Checking…',
  },
  tr: {
    title: 'Bu veri klasörü başka bir bilgisayara kilitli',
    body: 'Buraya başka bir bilgisayardan ya da Windows kullanıcısından taşınmış. Veri ekranında belirlediğin kurtarma parolasını yaz; bu bilgisayar bundan sonra klasörü kendisi açar.',
    placeholder: 'Kurtarma parolası',
    open: 'Kilidi aç',
    cancel: 'Çık',
    working: 'Denetleniyor…',
  },
};

/** @type {Bridge} */
const bridge = /** @type {{ atlasUnlock: Bridge }} */ (/** @type {unknown} */ (window)).atlasUnlock;
/** @param {string} id */
const byId = (id) => /** @type {HTMLElement} */ (document.getElementById(id));

const lang = new URLSearchParams(location.search).get('lang') === 'tr' ? 'tr' : 'en';
const words = TEXT[lang];
document.documentElement.lang = lang;
byId('title').textContent = words.title;
byId('body').textContent = words.body;
const field = /** @type {HTMLInputElement} */ (byId('password'));
const open = /** @type {HTMLButtonElement} */ (byId('open'));
const cancel = byId('cancel');
const note = byId('note');
field.placeholder = words.placeholder;
open.textContent = words.open;
cancel.textContent = words.cancel;

cancel.addEventListener('click', () => bridge.cancel());
byId('form').addEventListener('submit', (event) => {
  event.preventDefault();
  if (!field.value) return;
  open.disabled = true;
  field.disabled = true;
  note.className = '';
  note.textContent = words.working;
  const reopen = () => {
    field.value = '';
    field.disabled = false;
    open.disabled = false;
    field.focus();
  };
  bridge.submit(field.value).then(
    (answer) => {
      note.className = answer && answer.ok ? 'good' : 'bad';
      note.textContent = (answer && answer.message) || '';
      if (!answer || !answer.ok) reopen();
    },
    () => reopen(),
  );
});
