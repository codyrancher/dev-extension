// My Work's layout as the cluster holds it: YAML in the ConfigMap home-layout.mjs names (MY_WORK_LAYOUT),
// read through Steve as the person and read again every few seconds while the page is seen, so an agent's
// `kubectl apply` shows on an open page without a reload. No ConfigMap is the shipped layout; YAML that
// does not parse is said in the page's quiet line, over the default layout.
//
// The layout this browser last read is kept (my-work-cache.mjs) and is where the page starts: it draws at once and
// the read checks it. With nothing kept the layout is unknown until the read answers, and a read that fails leaves
// it unknown - the page keeps its loader - since only a 404 or a 403 says the default is the layout.
//
// Since multi-user phase 2 (P2.13) the layout is the person's: dev-api's topic `/prefs/<owner>/layout` answers
// `{ layout, source }`, their own (`own`) over the cluster's (`cluster`) over the shipped one (`default`), and pushes
// it when either changes. The ConfigMap read and its 4 s poll are kept only for a dev-api with no such route.
import { reactive } from 'vue';
import jsyaml from 'js-yaml';
import {
  devFetch, clusterBase, currentOwner, DEV_API,
} from '../api';
import { watch } from '../events';
import { everyWhileShown } from '../read-pacing.mjs';
import { MY_WORK_LAYOUT } from '../home-layout.mjs';
import { readKept, writeKept } from '../page-memory.mjs';
import {
  LAYOUT_KEPT, layoutFromKept, layoutAfterRead, layoutChanged, keptLayout,
} from '../my-work-cache.mjs';

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

/** How often an open page reads the ConfigMap again: a few seconds after an agent applies a change. */
export const LAYOUT_READ_MS = 4000;

const PATH = `${ clusterBase('local') }/v1/configmaps/${ MY_WORK_LAYOUT.namespace }/${ MY_WORK_LAYOUT.name }`;

/** Parse the layout text: `{ doc }`, or `{ error }` naming where the YAML went wrong. */
export function parseLayout(text: string): { doc: Json; error: string } {
  if (!text.trim()) {
    return { doc: undefined, error: '' };
  }
  try {
    // The core schema: plain YAML values and nothing a tag can turn into code, in js-yaml 3 and 4 alike.
    return { doc: jsyaml.load(text, { schema: jsyaml.CORE_SCHEMA }), error: '' };
  } catch (e) {
    const mark = (e as { mark?: { line: number; column: number } })?.mark;
    const where = mark ? ` at line ${ mark.line + 1 }, column ${ mark.column + 1 }` : '';

    // Said on the page after whose layout it is (home-layout.mjs layoutLines), so it names no key or ConfigMap.
    return { doc: undefined, error: `it is not valid YAML${ where }: ${ String((e as Error)?.message || e).split('\n')[0].slice(0, 160) }; showing the default layout` };
  }
}

const kept = layoutFromKept(readKept(LAYOUT_KEPT));
const keptParsed = parseLayout(kept.text);

export const layoutSource = reactive({
  /** The parsed document, or undefined for no ConfigMap (or one this person cannot read). */
  doc:     keptParsed.doc as Json,
  /** The text it was parsed from, so an unchanged read parses nothing. */
  text:    kept.text,
  /** The ConfigMap's resourceVersion it was read at, '' for none. */
  rv:      kept.rv,
  /** Why the document could not be had, in a sentence, or ''. */
  error:   keptParsed.error,
  /** Whether the layout to draw is known: read on this visit, or kept from the last (my-work-cache.mjs). */
  known:   kept.known,
  /** Whether it has been read at least once this visit. */
  read:    false,
  /** Whose layout it is, from dev-api's topic: `own`, `cluster` or `default`; '' when read from the ConfigMap. */
  source:  '',
});

/** How often the topic is read again while the page has no socket: the socket pushes every change. */
export const LAYOUT_TOPIC_MS = 30_000;

/**
 * The ConfigMap as a read answers it (my-work-cache.mjs layoutAfterRead): `{ rv, text }`; `{ status }` for a 404
 * (none made yet) or a 403 (not this person's to read), both of which mean the default; `{ error }` for a failure.
 */
async function fetchLayout(): Promise<Json> {
  try {
    const found = await devFetch(PATH);
    const text = found?.data?.[MY_WORK_LAYOUT.key];

    return { rv: String(found?.metadata?.resourceVersion || ''), text: typeof text === 'string' ? text : '' };
  } catch (e) {
    const status = Number((e as { status?: number })?.status) || 0;

    if (status === 404 || status === 403) {
      return { status };
    }

    return { error: String((e as Error)?.message || e).slice(0, 120) };
  }
}

/**
 * The topic's answer as a read's (layoutAfterRead): `{ rv, text }` with the source as its `rv`, so a change of either
 * is a change; anything else is a failed read.
 */
export function layoutFromTopic(value: Json): Json {
  if (!value || typeof value !== 'object' || typeof value.layout !== 'string') {
    return { error: 'the layout answer had no layout' };
  }

  return { rv: String(value.source || ''), text: value.layout };
}

/** Read the ConfigMap now and take what it says. A failed read keeps what was known before, kept or read. */
export async function readLayout(): Promise<void> {
  takeLayout(await fetchLayout());
}

/** Take one answer: the ConfigMap's (fetchLayout) or the topic's (layoutFromTopic). */
function takeLayout(answer: Json): void {
  const next = layoutAfterRead(layoutSource, answer);

  if (next.failed) {
    // Said while it matters: with nothing known the loader waits and says it is trying again; a kept layout says it is
    // the kept one. Plain words in both (design review phase 2, W1 and R4-M2): why the read failed is not the page's.
    if (!next.known) {
      layoutSource.error = 'My Work\'s layout could not be read. Trying again.';
    } else if (!layoutSource.read) {
      // Plain words only (design review phase 2, W1): why the read failed is for the trace, not the page.
      layoutSource.error = 'My Work\'s layout could not be read, so it shows as this browser last saw it.';
    }
  } else if (layoutChanged(layoutSource, next) || /could not be read/.test(layoutSource.error)) {
    const parsed = parseLayout(next.text);

    layoutSource.doc = parsed.doc;
    layoutSource.error = parsed.error;
  }
  layoutSource.text = next.text;
  layoutSource.rv = next.rv;
  layoutSource.known = next.known;
  layoutSource.read = true;
  if (next.known && !next.failed) {
    writeKept(LAYOUT_KEPT, keptLayout(next));
  }
}

/**
 * Follow the person's layout while the page is seen: dev-api's topic, read once now and then pushed. A dev-api with no
 * such route (a 404 or 405, from before phase 2) is followed as before: the ConfigMap, read now and every few seconds.
 * Answers the stop.
 */
export function watchLayout(): () => void {
  let stop: (() => void) | null = null;
  let stopped = false;
  const take = (value: Json) => {
    layoutSource.source = String(value?.source || '');
    takeLayout(layoutFromTopic(value));
  };

  (async() => {
    const owner = await currentOwner().catch(() => '');
    const topic = owner ? `/prefs/${ owner }/layout` : '';
    const first: Json = topic ? await devFetch(`${ DEV_API }${ topic }`).then((value: Json) => ({ value }), (e: Json) => ({ status: Number(e?.status) || 0, error: String(e?.message || e).slice(0, 120) })) : { status: 404 };

    if (stopped) {
      return;
    }
    if (first.status === 404 || first.status === 405) {
      readLayout();
      stop = everyWhileShown(() => {
        readLayout();
      }, LAYOUT_READ_MS);

      return;
    }
    // A route that did not answer is a failed read, said as any is; the topic is followed from here either way.
    if ('value' in first) {
      take(first.value);
    } else {
      takeLayout({ error: first.error });
    }
    stop = watch(topic, take, { every: LAYOUT_TOPIC_MS });
  })();

  return () => {
    stopped = true;
    stop?.();
  };
}

/** A layout document as the YAML an agent would write, for the prompt that asks to change it. */
export function layoutYaml(doc: Json): string {
  try {
    return jsyaml.dump(doc, { lineWidth: 120, noRefs: true, schema: jsyaml.CORE_SCHEMA });
  } catch {
    return '';
  }
}
