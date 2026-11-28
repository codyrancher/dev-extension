/**
 * The lab, before an agent tries it (2026-11-20): whether the VPN is up, which shared instances there are, and
 * whether each answers now. Agents went at the lab's Harvesters without knowing whether it was reachable,
 * and were pointed at the Confluence page that lists them by hand. GET /lab answers all three (server.mjs reads
 * the page and the VPN, and knocks on each instance); this is the reading of the page's table, which keeps the
 * product, where it is, its version, its address and its node - and never its credentials or passwords.
 */

import { devSettings } from '../dev-settings.mjs';

/** The Confluence page that lists the shared lab instances: the cluster's `labPage` setting, '' while it is unset. */
export function labPageId() {
  return devSettings().labPage;
}

/** How long the page's table is kept: it changes when somebody reinstalls a machine, not by the minute. */
export const LAB_PAGE_TTL_MS = 10 * 60_000;

/**
 * The table's rows, from the page as plain text: each starts at a product (`Harvester |`, `Rancher |`) and runs
 * to the next; cells are split on `|` and their lines joined. The cells after the node (credentials, an SSH
 * password) are dropped here and never leave.
 */
export function labInstancesFrom(text) {
  const body = String(text || '');
  const starts = [...body.matchAll(/(^|\n)\s*(Harvester|Rancher)\s*\|/g)].map((m) => m.index + m[1].length);
  const out = [];

  for (let i = 0; i < starts.length; i++) {
    const cells = body.slice(starts[i], starts[i + 1] ?? body.length).split(/\n\s*#{1,6}\s/)[0].split('|').map((c) => c.replace(/\s+/g, ' ').trim());
    const url = cells.find((c) => /^https?:\/\//.test(c)) || '';

    if (!url) {
      continue;
    }
    const at = cells.indexOf(url);
    const node = cells[at + 1] || '';

    out.push({
      product:  cells[0],
      location: cells[1] || '',
      // The version cell can carry a paragraph of notes after it: the version is its first words.
      version:  (cells[2] || '').split(/\s(?=[A-Z][a-z])/)[0].slice(0, 60),
      url:      url.replace(/\/+$/, ''),
      // A node's name is one word; a cell with a sentence in it is a note, not a node.
      node:     /^[\w.-]+$/.test(node) ? node : '',
    });
  }

  return out;
}

/** Where to knock: the host and port an instance's address names. */
export function labTarget(url) {
  try {
    const u = new URL(url);

    return { host: u.hostname, port: Number(u.port) || (u.protocol === 'http:' ? 80 : 443) };
  } catch {
    return null;
  }
}
