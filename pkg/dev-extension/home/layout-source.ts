// My Work's layout as the cluster holds it: YAML in the ConfigMap home-layout.mjs names (MY_WORK_LAYOUT),
// read through Steve as the person and read again every few seconds while the page is seen, so an agent's
// `kubectl apply` shows on an open page without a reload. No ConfigMap is the shipped layout; YAML that
// does not parse is said in the page's quiet line, over the default layout.
//
// The layout this browser last read is kept (my-work-cache.mjs) and is where the page starts: it draws at once and
// the read checks it. With nothing kept the layout is unknown until the read answers, and a read that fails leaves
// it unknown - the page keeps its loader - since only a 404 or a 403 says the default is the layout.
import { reactive } from 'vue';
import jsyaml from 'js-yaml';
import { devFetch, clusterBase } from '../api';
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

    return { doc: undefined, error: `${ MY_WORK_LAYOUT.key } is not valid YAML${ where }: ${ String((e as Error)?.message || e).split('\n')[0].slice(0, 160) }; showing the default layout` };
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
});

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

/** Read the ConfigMap now and take what it says. A failed read keeps what was known before, kept or read. */
export async function readLayout(): Promise<void> {
  const next = layoutAfterRead(layoutSource, await fetchLayout());

  if (next.failed) {
    // Said while it matters: with nothing known the loader waits and says why; a kept layout says it is the kept one.
    if (!next.known) {
      layoutSource.error = `the layout could not be read (${ next.failed }); trying again`;
    } else if (!layoutSource.read) {
      layoutSource.error = `the layout could not be read (${ next.failed }); showing it as this browser last read it`;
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

/** Follow the ConfigMap while the page is seen: read now, then every few seconds. Answers the stop. */
export function watchLayout(): () => void {
  readLayout();

  return everyWhileShown(() => {
    readLayout();
  }, LAYOUT_READ_MS);
}

/** A layout document as the YAML an agent would write, for the prompt that asks to change it. */
export function layoutYaml(doc: Json): string {
  try {
    return jsyaml.dump(doc, { lineWidth: 120, noRefs: true, schema: jsyaml.CORE_SCHEMA });
  } catch {
    return '';
  }
}
