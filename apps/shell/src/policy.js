/**
 * What this window is allowed to load, and what has to leave it.
 *
 * Separated from `main.js` so it can be tested without starting Electron, and because it is the
 * one security claim the shell makes on its own. In a browser the address bar is the thing that
 * tells you where you are; a chromeless window has no address bar, so a page that navigated
 * somewhere else would look exactly like ATLAS while being something else entirely. A note can
 * contain a link, notes can arrive from the phone, and one day they may be written by a model —
 * so "the window only ever shows the local core" has to be enforced rather than assumed.
 *
 * Two rules, and the second is as important as the first:
 *
 *   - **Same origin, or nothing.** Not "starts with", not "contains": the parsed origin compared
 *     for equality, so `http://127.0.0.1:4317.example.com` and `http://127.0.0.1:4318` are both
 *     simply not this application.
 *   - **What leaves goes to a browser, and only if it is the web.** `http` and `https` open
 *     outside. A `file:` link would open a local file, and the more exotic schemes hand the
 *     operating system a string to interpret — neither is something a note should be able to
 *     trigger by being clicked.
 */

/**
 * Is this the local core — the one origin this window may show?
 *
 * @param {string} url
 * @param {string} origin
 * @returns {boolean}
 */
export function isSameApp(url, origin) {
  try {
    return new URL(url).origin === origin;
  } catch {
    // Not a URL. `about:blank`, a malformed href, a data: URI — none of them are the core.
    return false;
  }
}

/**
 * The address to hand to the system browser, or null if nothing should happen.
 *
 * @param {string} url
 * @returns {string | null}
 */
export function externalTarget(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.href;
  } catch {
    return null;
  }
}

/**
 * What a core started *by this window* binds to.
 *
 * Not the same question as where the window connects, which is always loopback. This is about the
 * core the shell starts when it finds none running, and it is here because a drill found it the
 * hard way: with nothing running, the shortcut started a core on loopback while the logon entry
 * starts one on `0.0.0.0`, so whether the phone worked in the morning depended on which of the two
 * had happened to start it. Everything on screen looked correct either way.
 *
 * Two ways of starting the same program that disagree about something the student can see is
 * worse than either answer on its own — so this matches the logon entry, and `ATLAS_BIND`
 * overrides both.
 *
 * @param {Record<string, string | undefined>} env
 * @returns {string}
 */
export function coreBinding(env) {
  const declared = env.ATLAS_BIND;
  return declared !== undefined && declared.trim().length > 0 ? declared.trim() : '0.0.0.0';
}
