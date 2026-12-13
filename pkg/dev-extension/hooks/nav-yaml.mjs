// Pure YAML list-form parser, serializer, and runtime evaluator for `nav` hooks (N-7).
//
// Browser-safe (zero Node or DOM dependencies) so both `hooks/runtime.ts` and `HookNavEditor.vue`
// can parse, edit, serialize, and evaluate list-form navigation hooks without pulling a YAML parser.
import { KEPT_MENU_IDS } from './nav-surface.mjs';

const TOP_KEYS = new Set(['kind', 'apiVersion', 'bar', 'menu']);
const ENTRY_KEYS = new Set(['id', 'label', 'to', 'visible', 'hidden', 'order', 'divider']);
const ID_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const PATH_RE = /^[a-z0-9:_-]+(?:\/[a-z0-9:_-]+)*$/;

function stripYamlComment(line) {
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

function parseYamlScalar(raw) {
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

function formatYamlScalar(value) {
  if (typeof value === 'boolean' || typeof value === 'number') {
    return String(value);
  }
  const s = String(value ?? '');

  if (/^[A-Za-z0-9._/-]+$/.test(s) && s !== 'true' && s !== 'false' && !/^-?\d+(?:\.\d+)?$/.test(s)) {
    return s;
  }

  return JSON.stringify(s);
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

  return Boolean(clean) && !clean.includes('..') && !clean.includes('//') && PATH_RE.test(clean);
}

/** Return true when `nav` hook source uses the YAML list form rather than JS code form (N-7). */
export function isNavYaml(source) {
  const lines = String(source ?? '').split(/\r?\n/);

  for (const raw of lines) {
    const line = stripYamlComment(raw).trim();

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

/**
 * Parse and validate a `nav` YAML list-form hook (N-7).
 * Returns `{ ok, format: 'list', kind, apiVersion, bar, menu, errors }`.
 */
export function parseNavYaml(source) {
  const lines = String(source ?? '').split(/\r?\n/);
  const errors = [];
  const sections = { bar: null, menu: null };
  let kind = 'nav';
  let apiVersion = 1;
  let activeSection = '';
  let currentEntry = null;

  for (let idx = 0; idx < lines.length; idx++) {
    const lineNo = idx + 1;
    const raw = stripYamlComment(lines[idx]);

    if (!raw.trim()) {
      continue;
    }
    const indent = raw.length - raw.trimStart().length;
    const trimmed = raw.trim();

    if (indent === 0) {
      const m = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(trimmed);

      if (!m) {
        errors.push({ line: lineNo, message: `Line ${ lineNo }: expected a top-level YAML key (kind, apiVersion, bar, or menu).` });
        continue;
      }
      const key = m[1];
      const rest = m[2].trim();

      if (!TOP_KEYS.has(key)) {
        errors.push({ line: lineNo, message: `Line ${ lineNo }: unknown top-level key "${ key }" in nav YAML.` });
        activeSection = '';
        currentEntry = null;
        continue;
      }
      if (key === 'kind') {
        const val = String(parseYamlScalar(rest));

        if (val !== 'nav') {
          errors.push({ line: lineNo, message: `Line ${ lineNo }: nav YAML "kind" must be "nav", got "${ val }".` });
        }
        kind = val;
        activeSection = '';
        currentEntry = null;
      } else if (key === 'apiVersion') {
        const val = Number(parseYamlScalar(rest));

        if (!Number.isInteger(val) || val !== 1) {
          errors.push({ line: lineNo, message: `Line ${ lineNo }: unsupported apiVersion "${ rest }"; expected 1.` });
        } else {
          apiVersion = val;
        }
        activeSection = '';
        currentEntry = null;
      } else {
        if (rest && rest !== '[]') {
          errors.push({ line: lineNo, message: `Line ${ lineNo }: "${ key }" must be a YAML list of entries.` });
        }
        sections[key] = [];
        activeSection = key;
        currentEntry = null;
      }
      continue;
    }

    if (!activeSection) {
      errors.push({ line: lineNo, message: `Line ${ lineNo }: unexpected indented line outside "bar" or "menu".` });
      continue;
    }
    if (trimmed.startsWith('-')) {
      const afterDash = trimmed.slice(1).trim();
      const entry = { _line: lineNo };

      sections[activeSection].push(entry);
      currentEntry = entry;
      if (afterDash) {
        const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(afterDash);

        if (!kv) {
          errors.push({ line: lineNo, message: `Line ${ lineNo }: expected "key: value" in ${ activeSection } list item.` });
        } else if (!ENTRY_KEYS.has(kv[1])) {
          errors.push({ line: lineNo, message: `Line ${ lineNo }: unknown entry field "${ kv[1] }" in ${ activeSection }.` });
        } else {
          entry[kv[1]] = parseYamlScalar(kv[2]);
        }
      }
      continue;
    }

    if (!currentEntry) {
      errors.push({ line: lineNo, message: `Line ${ lineNo }: expected a list item starting with "-" under "${ activeSection }".` });
      continue;
    }
    const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(trimmed);

    if (!kv) {
      errors.push({ line: lineNo, message: `Line ${ lineNo }: expected "key: value" inside ${ activeSection } entry.` });
      continue;
    }
    if (!ENTRY_KEYS.has(kv[1])) {
      errors.push({ line: lineNo, message: `Line ${ lineNo }: unknown entry field "${ kv[1] }" in ${ activeSection }.` });
      continue;
    }
    currentEntry[kv[1]] = parseYamlScalar(kv[2]);
  }

  if (sections.bar === null && sections.menu === null) {
    errors.push({ line: 1, message: 'Nav YAML list must define a "bar" or "menu" section.' });
  }

  const normalized = { bar: [], menu: [] };

  for (const secName of ['bar', 'menu']) {
    const rawList = sections[secName];

    if (!rawList) {
      continue;
    }
    const seenIds = new Set();

    for (const rawEntry of rawList) {
      const lineNo = rawEntry._line || 1;
      const isDivider = rawEntry.divider === true;

      if (!isDivider) {
        const id = String(rawEntry.id ?? '').trim();

        if (!id || !ID_RE.test(id)) {
          errors.push({ line: lineNo, message: `Line ${ lineNo }: ${ secName } entry requires a valid "id".` });
        } else if (seenIds.has(id)) {
          errors.push({ line: lineNo, message: `Line ${ lineNo }: duplicate id "${ id }" in ${ secName }.` });
        } else {
          seenIds.add(id);
        }
      }
      if (rawEntry.label !== undefined && (typeof rawEntry.label !== 'string' || !rawEntry.label.trim())) {
        errors.push({ line: lineNo, message: `Line ${ lineNo }: "label" in ${ secName } must be a non-empty string.` });
      }
      if (rawEntry.to !== undefined && (typeof rawEntry.to !== 'string' || !isValidNavTarget(rawEntry.to))) {
        errors.push({ line: lineNo, message: `Line ${ lineNo }: "to" in ${ secName } must be a valid Workbench path or https:// URL.` });
      }
      const hidden = rawEntry.hidden === true || rawEntry.visible === false;

      if (secName === 'menu' && typeof rawEntry.id === 'string' && KEPT_MENU_IDS.includes(rawEntry.id) && hidden) {
        errors.push({ line: lineNo, message: `Line ${ lineNo }: kept menu entry "${ rawEntry.id }" cannot be hidden.` });
      }

      const clean = {};

      if (rawEntry.id !== undefined) {
        clean.id = String(rawEntry.id);
      }
      if (rawEntry.label !== undefined) {
        clean.label = String(rawEntry.label);
      }
      if (rawEntry.to !== undefined) {
        clean.to = String(rawEntry.to);
      }
      if (rawEntry.visible !== undefined) {
        clean.visible = rawEntry.visible;
      }
      if (rawEntry.hidden !== undefined) {
        clean.hidden = rawEntry.hidden;
      }
      if (rawEntry.order !== undefined) {
        clean.order = rawEntry.order;
      }
      if (rawEntry.divider !== undefined) {
        clean.divider = rawEntry.divider;
      }
      normalized[secName].push(clean);
    }
  }

  return {
    ok:         errors.length === 0,
    format:     'list',
    kind,
    apiVersion,
    bar:        sections.bar ? normalized.bar : null,
    menu:       sections.menu ? normalized.menu : null,
    errors,
  };
}

/** Serialize a `{ bar?, menu?, apiVersion? }` model into clean nav YAML list form (N-7). */
export function serializeNavYaml(model = {}) {
  const lines = [
    'kind: nav',
    `apiVersion: ${ Number(model.apiVersion || 1) }`,
  ];

  const writeSection = (name, list) => {
    if (!Array.isArray(list)) {
      return;
    }
    if (list.length === 0) {
      lines.push(`${ name }: []`);

      return;
    }
    lines.push(`${ name }:`);
    for (const entry of list) {
      if (!entry || typeof entry !== 'object') {
        continue;
      }
      if (entry.divider === true && !entry.id) {
        lines.push('  - divider: true');
        continue;
      }
      lines.push(`  - id: ${ formatYamlScalar(entry.id) }`);
      if (entry.label !== undefined && entry.label !== '') {
        lines.push(`    label: ${ formatYamlScalar(entry.label) }`);
      }
      if (entry.to !== undefined && entry.to !== '') {
        lines.push(`    to: ${ formatYamlScalar(entry.to) }`);
      }
      if (entry.hidden === true || entry.visible === false) {
        lines.push('    hidden: true');
      }
      if (typeof entry.order === 'number' && Number.isFinite(entry.order)) {
        lines.push(`    order: ${ entry.order }`);
      }
    }
  };

  writeSection('bar', model.bar);
  writeSection('menu', model.menu);

  return `${ lines.join('\n') }\n`;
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
    if (item.divider === true && !item.id) {
      out.push({ id: `divider-${ out.length }`, divider: true, visible: true });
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

/**
 * Convert the currently rendered bar & menu entries (e.g. from a code-form `nav` hook) into a
 * YAML list model for `"Edit as a list instead"`.
 */
export function buildNavListFromRendered(stockBar, renderedBar, stockMenu, renderedMenu) {
  const convert = (stock, rendered, keptIds = []) => {
    const stockMap = new Map((stock || []).map((e) => [e.id, e]));
    const kept = new Set(keptIds);
    const seen = new Set();
    const list = [];

    for (const item of (rendered || [])) {
      if (!item || !item.id || seen.has(item.id)) {
        continue;
      }
      seen.add(item.id);
      const base = stockMap.get(item.id);

      if (base) {
        const entry = { id: item.id };

        if (!kept.has(item.id) && item.label && item.label !== base.label) {
          entry.label = item.label;
        }
        list.push(entry);
      } else if (item.to && isValidNavTarget(item.to)) {
        list.push({
          id:    item.id,
          label: item.label || item.id,
          to:    item.to,
        });
      }
    }

    for (const base of (stock || [])) {
      if (!seen.has(base.id) && !kept.has(base.id)) {
        list.push({ id: base.id, hidden: true });
      }
    }

    return list;
  };

  return {
    apiVersion: 1,
    bar:        convert(stockBar, renderedBar),
    menu:       convert(stockMenu, renderedMenu, KEPT_MENU_IDS),
  };
}
