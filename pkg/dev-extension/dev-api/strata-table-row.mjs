// One row of a table in a Strata note, written by what it says rather than where it is: dev-api's
// `PUT /strata/notes/{id}/table-row` (server.mjs), for automations that keep a table of their own in
// the person's notes - a `workspace.cost-update` script keeping every workspace's cost, to begin with.
//
// The table is the first in the note whose header names every column the row gives, matched without
// regard to case, dashes or spaces; the key column is put first when the table has no such column, so a
// table the person made with the rest of the headings is the one taken. The row is the one whose key
// cell reads the same as the given key - read, not hidden in a link (the owner's word) - else the first
// row with nothing in it, else a new one at the end. Only the cells named are written; every other cell,
// row and column is the person's and stays as it is, and only the table's own slice of the note's HTML is
// written again. Values are inline Markdown, links included, as the agents write a note.
//
// Pure, so `node --test` loads it; local imports only, for gen-dev-api.mjs to inline.
import {
  strataParseHtml, strataRows, strataCells, strataInlineHtml,
} from './strata-markdown.mjs';

const strataTableRowKey = (name) => String(name || '').trim().toLowerCase().replace(/[\s_-]+/g, ' ');
const strataTableRowEscText = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/ /g, '&nbsp;');
const strataTableRowEscAttr = (t) => String(t).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/ /g, '&nbsp;');

function strataTableRowText(node) {
  return node.text !== undefined ? node.text : (node.children || []).map(strataTableRowText).join('');
}

/** A row with nothing in it: no words, and nothing but cells, paragraphs and line breaks - a picture is something. */
function strataTableRowEmpty(node) {
  if (node.text !== undefined) {
    return !node.text.trim();
  }

  return ['tr', 'td', 'th', 'p', 'br'].includes(node.tag) && (node.children || []).every(strataTableRowEmpty);
}

const STRATA_TABLE_ROW_VOID = new Set(['br', 'hr', 'img', 'input', 'wbr', 'col']);

/** The parsed tree as HTML again, written the way the editor writes it. */
function strataTableRowHtml(node) {
  if (node.text !== undefined) {
    return strataTableRowEscText(node.text);
  }
  const attrs = Object.entries(node.attrs || {}).map(([k, v]) => ` ${ k }="${ strataTableRowEscAttr(v) }"`).join('');

  return STRATA_TABLE_ROW_VOID.has(node.tag) ? `<${ node.tag }${ attrs }>` : `<${ node.tag }${ attrs }>${ (node.children || []).map(strataTableRowHtml).join('') }</${ node.tag }>`;
}

/** Each outermost table in the HTML as its `[start, end)`: a table inside one goes with it. */
function strataTableRowSpans(html) {
  const spans = [];
  const re = /<(\/?)table\b[^>]*>/gi;
  let depth = 0;
  let start = -1;
  let m;

  while ((m = re.exec(html))) {
    if (!m[1]) {
      if (depth++ === 0) {
        start = m.index;
      }
    } else if (depth > 0 && --depth === 0) {
      spans.push([start, m.index + m[0].length]);
    }
  }

  return spans;
}

/** A cell holding one paragraph of inline Markdown. */
const strataTableRowCell = (tag, markdown = '') => ({ tag, attrs: {}, children: strataParseHtml(`<p>${ strataInlineHtml(markdown) }</p>`).children });

/** Where each named column is in a table's header row (-1 for one it lacks), and how many columns it has. */
function strataTableRowColumns(trs, names) {
  const header = trs.length ? strataCells(trs[0]).map((c) => strataTableRowKey(strataTableRowText(c))) : [];

  return { width: header.length, at: Object.fromEntries(names.map((name) => [name, header.indexOf(strataTableRowKey(name))])) };
}

/**
 * The note's HTML with one row of a table written, as `{ html, row }` - `row` saying whether it was
 * `updated` in place, `filled` into an empty row or `added` - or null when the note has no table whose
 * header names every column of `cells` but the key. `html` is the same string when nothing changed.
 *
 * @param {string} html The note's content.
 * @param {{ key: string, cells: Record<string, string> }} row The key column's name, and each column's
 *   value as inline Markdown; `cells[key]` is what finds the row.
 */
export function strataTableRow(html, { key, cells }) {
  const source = String(html || '');
  const names = Object.keys(cells || {});
  const want = strataTableRowText({ tag: 'p', children: strataParseHtml(strataInlineHtml(cells?.[key] ?? '')).children }).trim();

  if (!key || !(key in (cells || {})) || !want) {
    return null;
  }
  for (const [start, end] of strataTableRowSpans(source)) {
    const table = strataParseHtml(source.slice(start, end)).children.find((n) => n.tag === 'table');
    const trs = table ? strataRows(table) : [];
    let { width, at } = strataTableRowColumns(trs, names);

    if (!trs.length || names.some((name) => name !== key && at[name] < 0)) {
      continue;
    }
    // Compared written-to-written: the editor's own bytes may differ from this writer's (attribute
    // order, a character reference) for a table that has not changed at all.
    const was = strataTableRowHtml(table);

    if (at[key] < 0) {
      trs.forEach((tr, i) => tr.children.unshift(i === 0 ? strataTableRowCell('th', key) : strataTableRowCell('td')));
      ({ width, at } = strataTableRowColumns(trs, names));
    }
    let tr = trs.slice(1).find((r) => strataTableRowText(strataCells(r)[at[key]] || { text: '' }).trim() === want);
    let how = 'updated';

    if (!tr) {
      tr = trs.slice(1).find((r) => strataTableRowEmpty(r));
      how = 'filled';
    }
    if (!tr) {
      tr = { tag: 'tr', attrs: {}, children: [] };
      (table.children.find((c) => c.tag === 'tbody') || table).children.push(tr);
      how = 'added';
    }
    while (strataCells(tr).length < width) {
      tr.children.push(strataTableRowCell('td'));
    }
    const row = strataCells(tr);

    for (const name of names) {
      row[at[name]].children = strataTableRowCell('td', cells[name]).children;
    }
    const now = strataTableRowHtml(table);

    return { html: now === was ? source : source.slice(0, start) + now + source.slice(end), row: how };
  }

  return null;
}
