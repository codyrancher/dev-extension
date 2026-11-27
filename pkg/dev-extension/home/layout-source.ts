// My Work's layout as the cluster holds it: YAML in the ConfigMap home-layout.mjs names (MY_WORK_LAYOUT),
// read through Steve as the person and read again every few seconds while the page is seen, so an agent's
// `kubectl apply` shows on an open page without a reload. No ConfigMap is the shipped layout; YAML that
// does not parse is said in the page's quiet line, over the default layout.
import { reactive } from 'vue';
import jsyaml from 'js-yaml';
import { devFetch, clusterBase } from '../api';
import { everyWhileShown } from '../read-pacing.mjs';
import { MY_WORK_LAYOUT } from '../home-layout.mjs';

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

/** How often an open page reads the ConfigMap again: a few seconds after an agent applies a change. */
export const LAYOUT_READ_MS = 4000;

const PATH = `${ clusterBase('local') }/v1/configmaps/${ MY_WORK_LAYOUT.namespace }/${ MY_WORK_LAYOUT.name }`;

export const layoutSource = reactive({
  /** The parsed document, or undefined for no ConfigMap (or one this person cannot read). */
  doc:     undefined as Json,
  /** The text it was parsed from, so an unchanged read parses nothing. */
  text:    '',
  /** Why the document could not be had, in a sentence, or ''. */
  error:   '',
  /** Whether it has been read at least once this visit. */
  read:    false,
});

/** The ConfigMap's layout text, '' for none. A 404 (none made yet) and a 403 (not this person's to read) are both no layout. */
async function fetchText(): Promise<string> {
  try {
    const found = await devFetch(PATH);
    const text = found?.data?.[MY_WORK_LAYOUT.key];

    return typeof text === 'string' ? text : '';
  } catch (e) {
    const status = Number((e as { status?: number })?.status) || 0;

    if (status === 404 || status === 403) {
      return '';
    }
    throw e;
  }
}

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

/** Read the ConfigMap now and take what it says. A failed read keeps what was read before. */
export async function readLayout(): Promise<void> {
  try {
    const text = await fetchText();

    if (text !== layoutSource.text || !layoutSource.read) {
      const parsed = parseLayout(text);

      layoutSource.text = text;
      layoutSource.doc = parsed.doc;
      layoutSource.error = parsed.error;
    }
  } catch (e) {
    layoutSource.error = layoutSource.read ? '' : `the layout could not be read (${ String((e as Error)?.message || e).slice(0, 120) }); showing the default layout`;
  } finally {
    layoutSource.read = true;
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
