// Every workspace's chat cost, kept in a table in the person's Strata notes by dev-api's Lease holder
// (server.mjs, strataCostsTick).
//
// The rail says what a workspace's conversations have cost ("Chats $31.21", conversation-cost.mjs);
// the person wants that as a ledger in their notes, one row a workspace, kept current with no page
// open, and kept when the workspace is gone (the owner's word, 2026-11-18). So: every note labelled
// "workspace costs" has the first table in it whose header names Role, Issue, PR and Cost - in any
// order, beside any other columns - kept up to date, with a Workspace column put first when it has
// none. A row is a workspace's by the name in its Workspace column, there to be read rather than
// hidden in a link (the owner's word); a row with another name, or none, is the person's and is left
// alone, as is every cell in a column this does not fill. The name links to the workspace's page.
// Nothing here takes a row away, so a deleted workspace keeps the row it last had.
//
// Pure, so `node --test` loads it; local imports only, for gen-dev-api.mjs to inline.
import { strataParseHtml, strataRows, strataCells } from './strata-markdown.mjs';
import { roleOf, ROLES } from '../workspace-roles.mjs';

/** The label that puts a note in the job, matched without regard to case, dashes or spaces. */
export const STRATA_COSTS_LABEL = 'workspace costs';
/** The header cells a table has to have, by name, to be the one kept; `workspace` is added when missing. */
const STRATA_COSTS_NEEDED = ['role', 'issue', 'pr', 'cost'];
const STRATA_COSTS_COLUMNS = ['workspace', ...STRATA_COSTS_NEEDED];

const strataCostsKey = (name) => String(name || '').trim().toLowerCase().replace(/[\s_-]+/g, ' ');
const strataCostsEscText = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/ /g, '&nbsp;');
const strataCostsEscAttr = (t) => String(t).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/ /g, '&nbsp;');

/** A workspace's page, where its name in the table links to. */
export function strataCostsHref(name) {
  return `/dashboard/dev/c/_/workspaces/${ encodeURIComponent(name) }`;
}

/** The live notes in the job: those carrying the label. */
export function strataCostsNotes(notes, labels) {
  const ids = new Set((labels || []).filter((l) => strataCostsKey(l.name) === STRATA_COSTS_LABEL).map((l) => l.id));

  return ids.size ? (notes || []).filter((n) => !n.deleted && (n.label_ids || []).some((id) => ids.has(id))) : [];
}

/**
 * Each workspace's chat cost as the rail adds it: the conversations it still has, those with a
 * figure, summed. `items` are the conversation document's rows.
 */
export function strataCostsByWorkspace(items) {
  const out = new Map();

  for (const c of items || []) {
    if (c?.workspace && c.state !== 'gone' && typeof c.cost === 'number' && c.cost >= 0) {
      out.set(c.workspace, (out.get(c.workspace) || 0) + c.cost);
    }
  }

  return out;
}

/**
 * One workspace's row: its name, its role's name, its issue (a GitHub issue or a Jira ticket) and its
 * pull request as links when it has them, and what its conversations have cost.
 *
 * @param {{ name: string, role?: string, identity?: object }} workspace As workspacesForStatus lists it.
 * @param {{ links?: { label: string, url: string }[] } | undefined} status Its workspace status.
 */
export function strataCostsRow(workspace, status, usd) {
  const links = (Array.isArray(status?.links) ? status.links : []).filter((l) => /^https?:\/\//.test(String(l?.url || '')));
  const pr = links.find((l) => /^PR\b/.test(String(l.label || ''))) || null;
  const issue = links.find((l) => l !== pr) || null;
  const link = (l) => (l ? { label: String(l.label), url: String(l.url) } : null);

  return {
    workspace: String(workspace.name),
    role:      ROLES.find((r) => r.id === roleOf(workspace))?.label || 'Other',
    issue:     link(issue),
    pr:        link(pr),
    cost:      `$${ (Number(usd) || 0).toFixed(2) }`,
  };
}

function strataCostsLink(href, text) {
  return `<a target="_blank" rel="noopener noreferrer nofollow" href="${ strataCostsEscAttr(href) }">${ strataCostsEscText(text) }</a>`;
}

function strataCostsCell(column, row) {
  switch (column) {
  case 'workspace':
    return strataCostsLink(strataCostsHref(row.workspace), row.workspace);
  case 'role':
    return strataCostsEscText(row.role);
  case 'issue':
    return row.issue ? strataCostsLink(row.issue.url, row.issue.label) : '';
  case 'pr':
    return row.pr ? strataCostsLink(row.pr.url, row.pr.label) : '';
  default:
    return strataCostsEscText(row.cost);
  }
}

function strataCostsTextOf(node) {
  return node.text !== undefined ? node.text : (node.children || []).map(strataCostsTextOf).join('');
}

/** A row with nothing in it: no words, and nothing but cells, paragraphs and line breaks - a picture is something. */
function strataCostsEmpty(node) {
  if (node.text !== undefined) {
    return !node.text.trim();
  }

  return ['tr', 'td', 'th', 'p', 'br'].includes(node.tag) && (node.children || []).every(strataCostsEmpty);
}

const strataCostsNewCell = (tag, html = '') => ({ tag, attrs: {}, children: strataParseHtml(`<p>${ html }</p>`).children });

const STRATA_COSTS_VOID = new Set(['br', 'hr', 'img', 'input', 'wbr', 'col']);

/** The parsed tree as HTML again, written the way the editor writes it. */
function strataCostsHtml(node) {
  if (node.text !== undefined) {
    return strataCostsEscText(node.text);
  }
  const attrs = Object.entries(node.attrs || {}).map(([k, v]) => ` ${ k }="${ strataCostsEscAttr(v) }"`).join('');

  return STRATA_COSTS_VOID.has(node.tag) ? `<${ node.tag }${ attrs }>` : `<${ node.tag }${ attrs }>${ (node.children || []).map(strataCostsHtml).join('') }</${ node.tag }>`;
}

/** Each outermost table in the HTML as its `[start, end)`: a table inside one goes with it. */
function strataCostsSpans(html) {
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

/** Where each column is in a table's header row, by name (-1 for one it lacks), and how many there are. */
function strataCostsColumns(trs) {
  const header = trs.length ? strataCells(trs[0]).map((c) => strataCostsKey(strataCostsTextOf(c))) : [];

  return { width: header.length, at: Object.fromEntries(STRATA_COSTS_COLUMNS.map((name) => [name, header.indexOf(name)])) };
}

/**
 * The note's HTML with its costs table brought up to date with `rows`, or null when the note has no
 * such table. Only the table's own slice of the HTML is written again, so the rest of the note is
 * the same string it was. A workspace with a row has it filled in place, one without takes the first
 * empty row or a new one at the end, and every other row is left as it is.
 */
export function strataCostsTable(html, rows) {
  const source = String(html || '');

  for (const [start, end] of strataCostsSpans(source)) {
    const table = strataParseHtml(source.slice(start, end)).children.find((n) => n.tag === 'table');
    const trs = table ? strataRows(table) : [];
    let { width, at } = strataCostsColumns(trs);

    if (STRATA_COSTS_NEEDED.some((name) => at[name] < 0)) {
      continue;
    }
    // Compared written-to-written below: the editor's own bytes may differ from this writer's
    // (attribute order, a character reference) for a table that has not changed at all.
    const was = strataCostsHtml(table);

    // Which workspace a row is says itself in a column of its own, first, when the table has none.
    if (at.workspace < 0) {
      trs.forEach((tr, i) => tr.children.unshift(i === 0 ? strataCostsNewCell('th', 'Workspace') : strataCostsNewCell('td')));
      ({ width, at } = strataCostsColumns(trs));
    }
    const mine = new Map();
    // Rows with nothing in them at all are places left for rows, as a table made in the editor has:
    // filled first, in order, before any is added.
    const blank = [];

    for (const tr of trs.slice(1)) {
      const name = strataCostsTextOf(strataCells(tr)[at.workspace] || { text: '' }).trim();

      if (name && !mine.has(name)) {
        mine.set(name, tr);
      } else if (!name && strataCostsEmpty(tr)) {
        blank.push(tr);
      }
    }
    const holder = table.children.find((c) => c.tag === 'tbody') || table;

    for (const row of rows || []) {
      let tr = mine.get(row.workspace) || blank.shift();

      if (!tr) {
        tr = { tag: 'tr', attrs: {}, children: [] };
        holder.children.push(tr);
      }
      while (strataCells(tr).length < width) {
        tr.children.push(strataCostsNewCell('td'));
      }
      const cells = strataCells(tr);

      for (const column of STRATA_COSTS_COLUMNS) {
        cells[at[column]].children = strataParseHtml(`<p>${ strataCostsCell(column, row) }</p>`).children;
      }
    }
    const now = strataCostsHtml(table);

    return now === was ? source : source.slice(0, start) + now + source.slice(end);
  }

  return null;
}
