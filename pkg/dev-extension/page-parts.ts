// A press that needs a part of the page whose file is gone (V25). The parts opened now and then (Notes, Releases, the
// terminal, most sheets) are files of their own, read the first time each is opened, and Rancher serves only the
// installed version's. So after an update, a tab opened before it finds any part it had not read yet missing, and the
// press did nothing. Every such read goes through here:
// - a page that was asked for is opened by loading the browser's page there, when that loses nothing typed;
// - anything else is said in a notice with Reload page, and by the place itself where it has a line for it (partWords).
// A part nobody pressed for (hooks, a note's last words) says nothing: the bell already says that a version is installed.
import { createApp } from 'vue';
import { OUR_VERSION } from './api';
import { dashboardApp, whenDashboardStore } from './dashboard-app';
import PagePartNotice from './components/PagePartNotice.vue';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

/** webpack's own reader of a part's file, which it lets a module replace: what every `import()` here becomes. */
declare let __webpack_chunk_load__: ((id: string | number) => Promise<Json>) | undefined;

/** One press's parts that could not be read: `gone` with an update, or lost on the way; `href` is the page it was for. */
interface Lost { gone: boolean; pressed: boolean; href: string; said: boolean }

const TRIED_KEY = 'dev.part-reload';
const ASK_MS = 8_000;
/** One press reads several files at once: said once, when the last has failed and whoever asked has heard. */
const SAY_MS = 50;
/** What a reload would lose: words in a text area, an editor or a dialog's field. A chat's box keeps its own (`data-draft-kept`). */
const TYPED = ['textarea', '[contenteditable="true"]', '[role="dialog"] input'].map((s) => `${ s }:not([data-draft-kept], .xterm-helper-textarea, [type="checkbox"], [type="radio"])`).join(', ');

const lost = new WeakMap<object, Lost>();
let watching = false;
/** The press whose parts are failing now, and when that is said. */
let failing: Lost | null = null;
let saying: ReturnType<typeof setTimeout> | undefined;

export const PART_WORDS = {
  gone: 'Workbench was updated. Reload this page.',
  typed: 'Workbench was updated. Reloading this page loses what you typed, so save or copy it first.',
  lost: 'This part of Workbench did not load. Check your connection and try again.',
};

/** Whether Rancher no longer has the file. No answer at all is a connection that failed, which a reload would make worse. */
async function fileGone(url: string): Promise<boolean> {
  const answer = url ? await fetch(url, { method: 'HEAD', cache: 'no-store', signal: AbortSignal.timeout(ASK_MS) }).catch(() => null) : null;

  return answer?.status === 404;
}

function wordsTyped(): boolean {
  return [...document.querySelectorAll<Json>(TYPED)].some((el) => String(el.value ?? el.textContent ?? '').trim());
}

/** Once for each page and version: a version whose own file is missing must not load the page for ever. */
function firstTry(href: string): boolean {
  const mark = `${ OUR_VERSION } ${ href }`;

  try {
    if (window.sessionStorage.getItem(TRIED_KEY) === mark) {
      return false;
    }
    window.sessionStorage.setItem(TRIED_KEY, mark);

    return true;
  } catch {
    return false;
  }
}

let hideNotice: (() => void) | null = null;

/** The notice, over whatever page this is, Rancher's too: the drawer and its terminals are on all of them. */
function showNotice({ gone, href }: Lost): void {
  hideNotice?.();
  const host = document.createElement('div');

  host.className = 'dev-root dev-overlay';
  document.body.appendChild(host);
  const app = createApp(PagePartNotice, {
    words: gone ? PART_WORDS[wordsTyped() ? 'typed' : 'gone'] : PART_WORDS.lost, reload: gone, onReload: () => reloadPart(href), onClose: () => hideNotice?.(),
  });

  hideNotice = () => {
    hideNotice = null;
    app.unmount();
    host.remove();
  };
  app.mount(host);
}

/** Load the page again: the one that was asked for, or this one. */
export function reloadPart(href = ''): void {
  const { pathname, search, hash } = window.location;

  if (href && href !== `${ pathname }${ search }${ hash }`) {
    window.location.assign(href);
  } else {
    window.location.reload();
  }
}

function say(part: Lost): void {
  if (part.said || !(part.pressed || part.href)) {
    return;
  }
  if (part.gone && part.href && !wordsTyped() && firstTry(part.href)) {
    reloadPart(part.href);
  } else {
    showNotice(part);
  }
}

/** For a place that says it itself, so that the notice does not: why the part did not load, or null for any other failure. */
export function partWords(error: Json): { words: string; gone: boolean } | null {
  const part = error && typeof error === 'object' ? lost.get(error) : null;

  if (!part) {
    return null;
  }
  part.said = true;

  return { words: part.gone ? PART_WORDS.gone : PART_WORDS.lost, gone: part.gone };
}

/** Called once, before any part is read. */
export function watchPageParts(): void {
  if (watching || typeof __webpack_chunk_load__ !== 'function') {
    return;
  }
  watching = true;
  const read = __webpack_chunk_load__;

  __webpack_chunk_load__ = (id) => read(id).catch(async(error: Json) => {
    // Asked at once: a browser counts a press for a few seconds only, and one that cannot say is taken as pressed.
    const pressed = navigator.userActivation?.isActive !== false;
    const gone = await fileGone(String(error?.request || ''));

    if (!gone) {
      // Lost on the way: once more by itself.
      const again = await read(id).then((parts) => ({ parts }), () => null);

      if (again) {
        return again.parts;
      }
    }
    const part: Lost = failing || {
      gone, pressed, href: '', said: false,
    };

    failing = part;
    if (error && typeof error === 'object') {
      lost.set(error, part);
    }
    clearTimeout(saying);
    saying = setTimeout(() => {
      failing = null;
      say(part);
    }, SAY_MS);
    throw error;
  });
  whenDashboardStore(() => {
    const router = dashboardApp()?.config?.globalProperties?.$router;

    router?.onError?.((error: Json, to: Json) => {
      const part = error && typeof error === 'object' ? lost.get(error) : null;

      if (part && to?.fullPath) {
        part.href = router.resolve(to.fullPath).href;
      }
    });
  });
}
