// The list form of a `nav` hook (N-7): read, checked and applied to the bar and the menu, with no YAML library.
//
// One reader for the tab (`hooks/runtime.ts`) and for dev-api's check on save (`dev-api/hooks-validate.mjs`), so what
// saves is what runs. dev-api packs this file into its one scope: no page imports, and top-level names that say navYaml.
import { KEPT_MENU_IDS } from './nav-kept.mjs';

const NAV_YAML_TOP_KEYS = new Set(['kind', 'apiVersion', 'bar', 'menu']);
const NAV_YAML_ENTRY_KEYS = new Set(['id', 'label', 'to', 'visible', 'hidden', 'order', 'divider']);
const NAV_YAML_ID_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const NAV_YAML_PATH_RE = /^[a-z0-9:_-]+(?:\/[a-z0-9:_-]+)*$/;

function navYamlStripComment(line) {
  let quote = '';

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];

    if (quote) {
      if (ch === '\\' && quote === '"') {
        i++;
      } else if (ch === quote) {
        quote = '';
      }
    } else if (ch === '"' || ch === '\'') {
      quote = ch;
    } else if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i);
    }
  }

  return line;
}

function navYamlScalar(raw) {
  const s = String(raw ?? '').trim();

  if (!s) {
    return '';
  }
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    try {
      return JSON.parse(s);
    } catch {
      return s.slice(1, -1);
    }
  }
  if (s.startsWith('\'') && s.endsWith('\'') && s.length >= 2) {
    return s.slice(1, -1).replace(/''/g, '\'');
  }
  if (s === 'true') {
    return true;
  }
  if (s === 'false') {
    return false;
  }
  if (/^-?\d+(?:\.\d+)?$/.test(s)) {
    return Number(s);
  }

  return s;
}

/** Validate a `to` target in a `nav` YAML entry: Workbench path or `https://` URL. */
export function isValidNavTarget(to) {
  const s = String(to ?? '').trim();

  if (!s) {
    return false;
  }
  if (s.startsWith('https://')) {
    return s.length > 'https://'.length && !/\s/.test(s);
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) {
    return false;
  }
  const clean = s.replace(/^\/+|\/+$/g, '');

  return Boolean(clean) && !clean.includes('..') && !clean.includes('//') && NAV_YAML_PATH_RE.test(clean);
}

/** Return true when `nav` hook source uses the YAML list form rather than JS code form (N-7). */
export function isNavYaml(source) {
  const lines = String(source ?? '').split(/\r?\n/);

  for (const raw of lines) {
    const line = navYamlStripComment(raw).trim();

    if (!line) {
      continue;
    }
    if (/^(?:export|import|function|const|let|var|return)\b/.test(line) || line.startsWith('//') || line.startsWith('/*')) {
      return false;
    }
    if (/^(?:kind|apiVersion|bar|menu)\s*:/.test(line)) {
      return true;
    }

    return false;
  }

  return false;
}

/** What is wrong with one entry of `section` as read, in words, one a problem. `seen` holds the section's ids so far. */
function navYamlEntryErrors(entry, section, seen) {
  const wrong = [];
  const id = String(entry.id ?? '').trim();

  if (entry.divider !== true || entry.id !== undefined) {
    if (!NAV_YAML_ID_RE.test(id)) {
      wrong.push(`${ section } ${ entry.divider === true ? 'divider' : 'entry' } requires a valid "id".`);
    } else if (seen.has(id)) {
      wrong.push(`duplicate id "${ id }" in ${ section }.`);
    }
    seen.add(id);
  }
  if (entry.label !== undefined && (typeof entry.label !== 'string' || !entry.label.trim())) {
    wrong.push(`"label" in ${ section } must be a non-empty string.`);
  }
  if (entry.to !== undefined && (typeof entry.to !== 'string' || !isValidNavTarget(entry.to))) {
    wrong.push(`"to" in ${ section } must be a valid Workbench path or https:// URL.`);
  }
  for (const key of ['divider', 'visible', 'hidden']) {
    if (entry[key] !== undefined && typeof entry[key] !== 'boolean') {
      wrong.push(`"${ key }" in ${ section } must be true or false.`);
    }
  }
  if (entry.order !== undefined && typeof entry.order !== 'number') {
    wrong.push(`"order" in ${ section } must be a number.`);
  }
  if (section === 'menu' && KEPT_MENU_IDS.includes(entry.id) && (entry.hidden === true || entry.visible === false)) {
    wrong.push(`kept menu entry "${ entry.id }" cannot be hidden.`);
  }

  return wrong;
}

/**
 * Parse and validate a `nav` YAML list-form hook (N-7).
 * Returns `{ ok, format: 'list', kind, apiVersion, bar, menu, errors }`, a section it does not name as null and each
 * error as `{ line, message }`.
 */
export function parseNavYaml(source) {
  const errors = [];
  const sections = { bar: null, menu: null };
  const lineOf = new Map();
  const wrong = (line, what) => errors.push({ line, message: `Line ${ line }: ${ what }` });
  let kind = 'nav';
  let active = '';
  let entry = null;

  String(source ?? '').split(/\r?\n/).forEach((written, index) => {
    const line = index + 1;
    const raw = navYamlStripComment(written);
    const text = raw.trim();

    if (!text) {
      return;
    }
    if (raw === raw.trimStart()) {
      const top = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(text);

      if (!top) {
        wrong(line, 'expected a top-level YAML key (kind, apiVersion, bar, or menu).');

        return;
      }
      const [, key, value] = top;

      active = key in sections ? key : '';
      entry = null;
      if (!NAV_YAML_TOP_KEYS.has(key)) {
        wrong(line, `unknown top-level key "${ key }" in nav YAML.`);
      } else if (active) {
        if (value && value !== '[]') {
          wrong(line, `"${ key }" must be a YAML list of entries.`);
        }
        sections[key] = [];
      } else if (key === 'kind') {
        kind = String(navYamlScalar(value));
        if (kind !== 'nav') {
          wrong(line, `nav YAML "kind" must be "nav", got "${ kind }".`);
        }
      } else if (!/^1(\.\d+)?$/.test(String(navYamlScalar(value)))) {
        wrong(line, `unsupported apiVersion "${ value }"; expected 1.`);
      }

      return;
    }
    if (!active) {
      wrong(line, 'unexpected indented line outside "bar" or "menu".');

      return;
    }
    const starts = text.startsWith('-');
    const field = starts ? text.slice(1).trim() : text;

    if (starts) {
      entry = {};
      lineOf.set(entry, line);
      sections[active].push(entry);
    }
    if (!entry) {
      wrong(line, `expected a list item starting with "-" under "${ active }".`);
    } else if (field) {
      const pair = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(field);

      if (!pair) {
        wrong(line, `expected "key: value" in a ${ active } entry.`);
      } else if (!NAV_YAML_ENTRY_KEYS.has(pair[1])) {
        wrong(line, `unknown entry field "${ pair[1] }" in ${ active }.`);
      } else {
        entry[pair[1]] = navYamlScalar(pair[2]);
      }
    }
  });

  if (!sections.bar && !sections.menu) {
    errors.push({ line: 1, message: 'Nav YAML list must define a "bar" or "menu" section.' });
  }
  for (const section of ['bar', 'menu']) {
    const seen = new Set();

    for (const one of sections[section] || []) {
      navYamlEntryErrors(one, section, seen).forEach((what) => wrong(lineOf.get(one), what));
      for (const key of ['id', 'label', 'to']) {
        if (one[key] !== undefined) {
          one[key] = String(one[key]);
        }
      }
    }
  }

  return {
    ok: !errors.length, format: 'list', kind, apiVersion: 1, ...sections, errors,
  };
}

/**
 * Apply a YAML list-form section (`bar` or `menu`) to the current visible stock entries (N-7).
 * - Named visible stock entries render in the listed order (with optional `label` override).
 * - Listed entries with `hidden: true` or `visible: false` are omitted (except `keptIds`).
 * - Added custom `{ id, label, to }` entries are spliced in place.
 * - Any stock entry NOT named in `listEntries` is appended in stock order so new releases' entries appear (N-7).
 */
export function applyNavList(stockEntries, listEntries, opts = {}) {
  const stock = Array.isArray(stockEntries) ? stockEntries : [];

  if (!Array.isArray(listEntries)) {
    return stock.map((e) => ({ ...e }));
  }

  const keptSet = new Set(Array.isArray(opts.keptIds) ? opts.keptIds : []);
  const stockById = new Map(stock.map((e) => [e.id, e]));
  const mentioned = new Set();
  const out = [];

  for (const item of listEntries) {
    if (!item || typeof item !== 'object') {
      continue;
    }
    if (item.divider === true) {
      out.push({ id: item.id || `divider-${ out.length }`, divider: true, visible: true });
      continue;
    }
    const id = String(item.id || '').trim();

    if (!id || mentioned.has(id)) {
      continue;
    }
    mentioned.add(id);

    const base = stockById.get(id);
    const isKept = Boolean(base && (base.kept || keptSet.has(id)));
    const isHidden = item.hidden === true || item.visible === false;

    if (base) {
      if (isHidden && !isKept) {
        continue;
      }
      out.push({
        ...base,
        label:   isKept ? base.label : (item.label ? String(item.label) : base.label),
        visible: true,
      });
    } else if (!isHidden && item.to && isValidNavTarget(item.to)) {
      const target = String(item.to).trim();
      const external = target.startsWith('https://');

      out.push({
        id,
        label:    item.label ? String(item.label) : id,
        to:       target,
        external,
        kind:     external ? 'external' : 'custom',
        icon:     external ? 'icon-external-link' : 'icon-code',
        visible:  true,
      });
    }
  }

  // N-7: unmentioned stock entries appear after listed ones in stock order.
  for (const base of stock) {
    if (!mentioned.has(base.id)) {
      out.push({ ...base });
    }
  }

  return out;
}

/** Build `{ bar?, menu? }` transform functions from a YAML list-form `nav` hook source. */
export function createNavYamlTransform(source) {
  const parsed = parseNavYaml(source);

  if (!parsed.ok) {
    const first = parsed.errors[0];
    const err = new Error(first ? first.message : 'Invalid nav YAML');

    err.line = first?.line || 1;
    err.errors = parsed.errors;
    throw err;
  }

  return {
    bar: parsed.bar
      ? (entries) => applyNavList(entries, parsed.bar, { keptIds: [] })
      : undefined,
    menu: parsed.menu
      ? (entries) => applyNavList(entries, parsed.menu, { keptIds: KEPT_MENU_IDS })
      : undefined,
  };
}
