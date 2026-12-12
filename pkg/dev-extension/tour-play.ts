/**
 * The guided-tour player: one tour at a time over whatever page the person is on, Rancher's own pages included. A tour
 * is data (tour-format.mjs); this plays it. Mounted on `document.body` with the dashboard's context, as the builder's
 * drawer is, so it outlives every page a tour goes to.
 *
 * A step: go to its page when it is not there, do its actions (each skipped by its `if` / `unless`), wait for what it
 * points at, then show it. Every step sets itself up that way from wherever the page is, so Back, a jump and a reload
 * play it the same. The spotlights and the card follow their targets every frame as the page moves (tour-place.mjs).
 *
 * While a tour plays the page sends no write (tour-guard.ts): a tour shows, it never changes anything. A reload keeps
 * the tour and its step for the tab (sessionStorage), and plays it again from there. `window.__devTour` is the handle
 * the my-guided-tour skill's check drives the player by.
 */
import { createApp, reactive } from 'vue';
import { adoptDashboardContext, dashboardApp } from './dashboard-app';
import { devApi } from './reviews';
import { meNow, readMe } from './api';
import { readPrefs, patchPrefs } from './prefs';
import { CHANNEL } from './channel';
import { readTour, tourPlaysIn } from './tour-format.mjs';
import {
  around, onScreen, placeCard, TOUR_CARD_WIDTH, TOUR_PADDING
} from './tour-place.mjs';
import { guardTourWrites } from './tour-guard';
import { PLAYED_KEY, readPlayed, withPlayed } from './whats-new.mjs';
import TourPlayer from './components/tour/TourPlayer.vue';

/* eslint-disable @typescript-eslint/no-explicit-any */

type Box = { x: number; y: number; width: number; height: number };

export const tourState = reactive({
  tour:    null as any,
  index:   0,
  ready:   false,
  /** The tour's end running: the page put back, the card and the veil out of the way. */
  ending:  false,
  error:   '',
  blocked: [] as string[],
  boxes:   [] as Box[],
  card:    { top: 0, left: 0, width: TOUR_CARD_WIDTH.card },
});

/**
 * The tours this person has played, kept per person in their preferences (`playedTours`, F6.3) so there is no
 * cross-user leakage in a shared browser profile and played tours follow the person across browsers. Falls back to
 * `localStorage` only once to seed an empty preference for the adopted person. Reactive, so What's new's "New" and
 * pulse stop the moment a tour starts.
 */
export const playedTours = reactive({ ids: [] as string[] });

function normalizePlayed(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.filter((id): id is string => typeof id === 'string' && !!id) : [];
}

function readLegacyPlayedTours(): string[] {
  try {
    return readPlayed(window.localStorage.getItem(PLAYED_KEY));
  } catch (e) {
    return [];
  }
}

/** Sync played tour IDs from the caller's own preferences (F6.3); seeds once from localStorage for the adopted person. */
export async function syncPlayedTours(): Promise<string[]> {
  try {
    const prefs = await readPrefs() as any;
    const stored = normalizePlayed(prefs?.playedTours);

    if (stored.length) {
      playedTours.ids = stored;

      return stored;
    }
    const me = meNow.known ? meNow.record : await readMe().catch(() => null);

    if (me?.adopted === true) {
      const legacy = readLegacyPlayedTours();

      if (legacy.length) {
        playedTours.ids = legacy;
        patchPrefs([{ op: 'set', path: 'playedTours', value: legacy }]).catch(() => undefined);

        return legacy;
      }
    }
    playedTours.ids = [];

    return [];
  } catch (e) {
    return playedTours.ids;
  }
}

/** Remember that this person played the tour in their own preferences (F6.3). */
function notePlayed(id: string): void {
  const ids = withPlayed(playedTours.ids, id);

  playedTours.ids = ids;
  patchPrefs([{ op: 'set', path: 'playedTours', value: ids }]).catch(() => undefined);
}

if (typeof window !== 'undefined') {
  void syncPlayedTours();
}

const RESUME_KEY = 'dev.tour';
const HOST_ID = 'dev-tour-player';
/** How long a page gets to draw after a press or a move, and how long a step waits for what it points at. */
const SETTLE_MS = 350;
const FIND_MS = 8000;
/** How often the spotlights look for their elements again while a step shows. */
const LOOK_AGAIN_MS = 500;

class Cancelled extends Error {}

let run = 0;
let frame = 0;
let mounted = false;
let unguard: () => void = () => {};
/** The page the person started the tour on, to go back to when it ends. */
let startPath = '';
let measure: () => { width: number; height: number } = () => ({ width: TOUR_CARD_WIDTH.card, height: 0 });
let held: { index: number; at: number; groups: Element[][] } = { index: -1, at: 0, groups: [] };

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function alive(my: number): void {
  if (my !== run) {
    throw new Cancelled();
  }
}

/** The card's size as drawn, for placing it: TourPlayer.vue hands it over. */
export function setCardMeasure(fn: () => { width: number; height: number }): void {
  measure = fn;
}

function visible(el: Element | null): boolean {
  if (!el || !el.isConnected) {
    return false;
  }
  const style = window.getComputedStyle(el);

  return style.visibility !== 'hidden' && style.display !== 'none' && el.getClientRects().length > 0;
}

/** The player's own card and veil are never what a step means. */
const ours = (el: Element) => !!el.closest(`#${ HOST_ID }`);

const ROLES: Record<string, string> = {
  any:      '*',
  button:   'button, [role="button"]',
  link:     'a[href], [role="link"]',
  tab:      '[role="tab"]',
  heading:  'h1, h2, h3, h4, h5, h6, [role="heading"]',
  menuitem: '[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]',
};

const words = (el: Element) => ((el as HTMLElement).innerText || el.textContent || '').replace(/\s+/g, ' ').trim();

/** The element of that role saying exactly those words; the innermost one, so a button and not the row around it. */
function byWords(t: { text: string; in?: string; role?: string }): Element | null {
  let scope: Element | null = document.body;

  try {
    scope = t.in ? document.querySelector(t.in) : document.body;
  } catch (e) {
    return null;
  }
  if (!scope) {
    return null;
  }
  const want = t.text.replace(/\s+/g, ' ').trim();
  const said = [...scope.querySelectorAll(ROLES[t.role || 'any'])].filter((el) => !ours(el) && visible(el) && words(el) === want);

  return said.find((el) => !said.some((other) => other !== el && el.contains(other))) || null;
}

/** One element a tour names, on the page and visible now; null when it is not, or the page cannot read the selector. */
function one(t: any): Element | null {
  if (typeof t === 'string') {
    try {
      return [...document.querySelectorAll(t)].find((el) => !ours(el) && visible(el)) || null;
    } catch (e) {
      return null;
    }
  }

  return t?.text ? byWords(t) : null;
}

function present(selector: string): boolean {
  try {
    return [...document.querySelectorAll(selector)].some((el) => !ours(el) && visible(el));
  } catch (e) {
    return false;
  }
}

/** A step's spotlights, each the elements it is around that are on the page now. */
function groupsOf(step: any): Element[][] {
  return (step?.target || []).map((t: any) => (t.all ? t.all.map(one) : [one(t)]).filter(Boolean)).filter((g: Element[]) => g.length);
}

async function waitFor<T>(find: () => T, my: number, ms = FIND_MS): Promise<T | null> {
  const until = Date.now() + ms;

  for (;;) {
    const got = find();

    if (got) {
      return got;
    }
    alive(my);
    if (Date.now() > until) {
      return null;
    }
    await pause(100);
  }
}

/** The block that scrolls an element up and down: never sideways (a page scrolled sideways is a page broken). */
function scroller(el: Element): HTMLElement | null {
  for (let node = el.parentElement; node; node = node.parentElement) {
    if (/(auto|scroll)/.test(window.getComputedStyle(node).overflowY) && node.scrollHeight > node.clientHeight + 1) {
      return node;
    }
  }

  return null;
}

/** Brings an element into sight in its block: at its top, in its middle, or, asked for neither, only when it is not in sight. */
function reveal(el: Element, to = ''): void {
  const box = scroller(el);
  const r = el.getBoundingClientRect();
  const c = box ? box.getBoundingClientRect() : { top: 0, bottom: window.innerHeight, height: window.innerHeight };
  const out = r.top < c.top || r.bottom > c.bottom;
  let by = 0;

  if (to === 'top') {
    by = r.top - c.top - 12;
  } else if (to === 'center' || (out && r.height < c.height)) {
    by = r.top - c.top - (c.height - r.height) / 2;
  } else if (out) {
    by = r.top - c.top - 12;
  }
  if (Math.abs(by) < 1) {
    return;
  }
  if (box) {
    box.scrollTop += by;
  } else {
    window.scrollBy(0, by);
  }
}

function router(): any {
  return dashboardApp()?.config?.globalProperties?.$router || null;
}

/** The page the step is on: a path inside the dashboard, its query and fragment aside. */
async function go(path: string, my: number): Promise<void> {
  const r = router();

  if (!r) {
    throw new Error('the dashboard is not ready');
  }
  const now = String(r.currentRoute?.value?.fullPath || '').split(/[?#]/)[0];

  if (now !== path.split(/[?#]/)[0]) {
    await r.push(path).catch(() => {});
    await pause(SETTLE_MS);
    alive(my);
  }
}

function describe(t: any): string {
  return typeof t === 'string' ? t : `"${ t?.text }"`;
}

async function act(a: any, my: number): Promise<void> {
  if ((a.if && !present(a.if)) || (a.unless && present(a.unless))) {
    return;
  }
  if (a.pause !== undefined) {
    await pause(a.pause);
    alive(my);

    return;
  }
  if (a.wait) {
    if (!(await waitFor(() => present(a.wait), my))) {
      throw new Error(`${ a.wait } did not show`);
    }

    return;
  }
  if (a.key) {
    const at = document.activeElement || document.body;

    for (const type of ['keydown', 'keyup']) {
      at.dispatchEvent(new KeyboardEvent(type, { key: a.key, bubbles: true, cancelable: true }));
    }
    await pause(SETTLE_MS);
    alive(my);

    return;
  }
  if (a.type !== undefined) {
    const input = await waitFor(() => one(a.into), my) as HTMLInputElement | null;

    if (!input) {
      throw new Error(`nothing to type into: ${ a.into }`);
    }
    input.focus();
    input.value = a.type;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await pause(SETTLE_MS);
    alive(my);

    return;
  }
  const verb = a.click ? 'click' : a.hover ? 'hover' : 'scroll';
  const el = await waitFor(() => one(a[verb]), my);

  if (!el) {
    throw new Error(`nothing to ${ verb }: ${ describe(a[verb]) }`);
  }
  if (verb === 'scroll') {
    reveal(el, a.to);
    await pause(250);
    alive(my);

    return;
  }
  reveal(el);
  if (verb === 'hover') {
    el.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
    el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
  } else {
    (el as HTMLElement).click();
  }
  await pause(SETTLE_MS);
  alive(my);
}

function remember(): void {
  try {
    sessionStorage.setItem(RESUME_KEY, JSON.stringify({ tour: tourState.tour, index: tourState.index, from: startPath }));
  } catch (e) {}
}

function forget(): void {
  try {
    sessionStorage.removeItem(RESUME_KEY);
  } catch (e) {}
}

async function show(index: number): Promise<void> {
  const my = ++run;
  const step = tourState.tour.steps[index];

  Object.assign(tourState, {
    index, ready: false, error: '', blocked: [], boxes: [],
  });
  held = { index: -1, at: 0, groups: [] };
  try {
    if (step.go) {
      await go(step.go, my);
    }
    for (const a of step.do || []) {
      await act(a, my);
    }
    if (step.target?.length) {
      const found = await waitFor(() => groupsOf(step)[0]?.[0] || null, my);

      if (found) {
        reveal(found);
      } else {
        tourState.error = 'What this step points at is not on the page now.';
      }
    }
  } catch (e: any) {
    if (e instanceof Cancelled) {
      return;
    }
    tourState.error = `This step could not set up the page: ${ e?.message || e }.`;
  }
  if (my !== run) {
    return;
  }
  tourState.ready = true;
  remember();
}

const round = (b: Box): Box => ({
  x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height),
});

/** Every frame: the spotlights on what the step points at, wherever it is now, and the card beside them. */
function track(): void {
  frame = requestAnimationFrame(track);
  const { tour, index, ready } = tourState;

  if (!tour) {
    return;
  }
  const step = tour.steps[index];
  const now = Date.now();

  if (ready && (held.index !== index || now - held.at > LOOK_AGAIN_MS || held.groups.some((g) => g.some((el) => !el.isConnected)))) {
    held = { index, at: now, groups: groupsOf(step) };
  }
  const view = { width: window.innerWidth, height: window.innerHeight };
  const boxes = (ready ? held.groups : [])
    .map((g) => around(g.map((el) => {
      const r = el.getBoundingClientRect();

      return {
        x: r.left, y: r.top, width: r.width, height: r.height,
      };
    }), TOUR_PADDING))
    .map((b) => b && onScreen(b, view))
    .filter(Boolean)
    .map((b) => round(b as Box));
  const preferred = step.story ? TOUR_CARD_WIDTH.story : step.wide ? TOUR_CARD_WIDTH.wide : TOUR_CARD_WIDTH.card;
  const at = placeCard({
    view, size: { width: preferred, height: measure().height }, boxes, place: step.place || '',
  });
  const card = { top: at.top, left: at.left, width: Math.min(at.width || preferred, view.width - 32) };

  if (JSON.stringify(boxes) !== JSON.stringify(tourState.boxes)) {
    tourState.boxes = boxes;
  }
  if (JSON.stringify(card) !== JSON.stringify(tourState.card)) {
    tourState.card = card;
  }
}

function typing(el: Element | null): boolean {
  return !!el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || (el as HTMLElement).isContentEditable);
}

/**
 * Escape ends the tour; the arrows go to the next step and back, unless a field has the keyboard. A person's keys only:
 * a step's own `key` action (an Escape that closes a menu) is the page's to hear, not a reason to end the tour.
 */
function onKey(e: KeyboardEvent): void {
  if (!e.isTrusted || !tourState.tour || typing(document.activeElement) || e.altKey || e.ctrlKey || e.metaKey) {
    return;
  }
  const to = { Escape: endTour, ArrowRight: nextStep, ArrowLeft: backStep }[e.key];

  if (to) {
    e.preventDefault();
    e.stopPropagation();
    to();
  }
}

function mount(): void {
  if (mounted) {
    return;
  }
  mounted = true;
  const host = document.createElement('div');

  host.id = HOST_ID;
  // Ours, so the product's styles and tokens reach it (overlay.ts says why a body mount needs this)
  host.className = 'dev-root dev-overlay';
  document.body.appendChild(host);
  // The player handed in, not imported back by the component: the two would import each other
  const app = createApp(TourPlayer, {
    player: {
      state: tourState, next: nextStep, back: backStep, stop: endTour, setCardMeasure,
    },
  });

  adoptDashboardContext(app);
  app.mount(host);
}

/** Why a tour cannot be played in this tab, or '' when it can: readTour's first problem, or the wrong kind of tab. */
export function tourProblem(raw: any): string {
  const { tour, problems } = readTour(raw);

  if (!tour) {
    return `This tour cannot be played: ${ problems[0] }.`;
  }
  if (!tourPlaysIn(tour, CHANNEL)) {
    return tour.channel === 'live' ? 'This tour is about the Live build: play it in a Live tab.' : 'This tour is about the installed version: play it in a tab that is not Live.';
  }

  return '';
}

/**
 * Play a tour from its first step, or `index`. A tour that cannot be played (readTour's problems, or a Live tour in a
 * stable tab) is refused with why, before anything on the page moves. `from` is the page to go back to at the end
 * (a resumed tour's); else the page it is started on.
 */
export async function playTour(raw: any, index = 0, from = ''): Promise<void> {
  const problem = tourProblem(raw);

  if (problem) {
    throw new Error(problem);
  }
  const { tour } = readTour(raw);

  if (!tour) {
    throw new Error('The tour could not be read.');
  }
  stopTour();
  notePlayed(tour.id);
  mount();
  startPath = from || String(router()?.currentRoute?.value?.fullPath || '');
  tourState.tour = tour;
  unguard = guardTourWrites((what) => {
    if (!tourState.blocked.includes(what)) {
      tourState.blocked = [...tourState.blocked, what];
    }
  });
  frame = requestAnimationFrame(track);
  window.addEventListener('keydown', onKey, true);
  await show(Math.max(0, Math.min(index, tour.steps.length - 1)));
}

/** The Rancher's tours (GET /tours): `[{ id, title, summary, channel, about, steps, saved }]`. */
export function listTours(): Promise<any[]> {
  return devApi('/tours') as Promise<any[]>;
}

/** One of the Rancher's tours, as saved. */
export function fetchTour(id: string): Promise<any> {
  return devApi(`/tours/${ encodeURIComponent(id) }`) as Promise<any>;
}

export async function playTourById(id: string, index = 0): Promise<void> {
  await playTour(await fetchTour(id), index);
}

/**
 * End the tour the way a person does (Finish, End tour, Escape): its `end` puts the page back, with no write let out
 * while it does, then the person is back on the page they started it on.
 */
export async function endTour(): Promise<void> {
  const { tour } = tourState;

  if (!tour) {
    return;
  }
  const my = ++run;

  Object.assign(tourState, { ready: false, ending: true, boxes: [] });
  try {
    if (tour.end?.go) {
      await go(tour.end.go, my);
    }
    for (const a of tour.end?.do || []) {
      await act(a, my);
    }
    if (startPath) {
      await go(startPath, my);
    }
  } catch (e) {
    if (e instanceof Cancelled) {
      return;
    }
  }
  if (my === run) {
    stopTour();
  }
}

/** Stop at once, the page left as it is: another tour starting, or the check's own reset. */
export function stopTour(): void {
  run += 1;
  unguard();
  unguard = () => {};
  if (frame) {
    cancelAnimationFrame(frame);
    frame = 0;
  }
  window.removeEventListener('keydown', onKey, true);
  Object.assign(tourState, {
    tour: null, ready: false, ending: false, error: '', blocked: [], boxes: [],
  });
  forget();
}

export function nextStep(): void {
  const { tour, index, ready } = tourState;

  if (!tour || !ready) {
    return;
  }
  if (index < tour.steps.length - 1) {
    show(index + 1);
  } else {
    endTour();
  }
}

export function backStep(): void {
  if (tourState.tour && tourState.index > 0) {
    show(tourState.index - 1);
  }
}

export function jumpTo(index: number): void {
  if (tourState.tour && index >= 0 && index < tourState.tour.steps.length) {
    show(index);
  }
}

/** After a reload: the tour this tab was playing, at its step. */
export function resumeTour(): void {
  let kept: any = null;

  try {
    kept = JSON.parse(sessionStorage.getItem(RESUME_KEY) || 'null');
  } catch (e) {}
  if (kept?.tour) {
    playTour(kept.tour, kept.index || 0, kept.from || '').catch(() => forget());
  }
}

/**
 * The handle the my-guided-tour skill's check plays a tour by, in the agent's own browser. `read` is every problem
 * readTour finds (none: the tour is well formed), so the check can list them all at once.
 */
(window as any).__devTour = {
  read: (raw: any) => readTour(raw).problems, play: playTour, playById: playTourById, list: listTours, stop: endTour, abort: stopTour, next: nextStep, back: backStep, jump: jumpTo, state: tourState,
};
