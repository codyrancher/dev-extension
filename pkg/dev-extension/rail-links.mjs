/**
 * ── workspace design (2026-11-27) ── A section title as a review link says it: the name as the link's
 * text, and the count in its parentheses as a badge after it, at most four words, so a badge never holds
 * a sentence (the designer's check 8). `Your threads (4 answered, 1 waiting on the developer)` is
 * "Your threads" and "4 answered, 1 waiting"; the whole title stays the link's tooltip and the modal's
 * header. Plain, so tests/rail-links.test.mjs runs it as it is.
 */

import { threadsTitle } from './rail-titles.mjs';

const words = (text) => String(text || '').trim().split(/\s+/).filter(Boolean).length;

/** The badge's tone from the title's coloured pieces (rail-titles.mjs): a warning wins, then news, then good. */
function toneOf(parts) {
  const tones = (parts || []).map((part) => part.tone).filter(Boolean);

  if (tones.includes('warn')) {
    return 'attention';
  }
  if (tones.includes('new')) {
    return 'accent';
  }
  if (tones.includes('good')) {
    return 'done';
  }

  return 'default';
}

/** `{ label, badge, tone }` for a section title, the badge '' when there is no count to show. */
export function linkLabelOf(title, parts) {
  const match = /^(.*?)\s*\(([^()]+)\)\s*$/.exec(String(title || ''));

  if (!match) {
    return { label: String(title || ''), badge: '', tone: 'default' };
  }
  const [, label, inside] = match;
  let badge = inside.trim();

  if (words(badge) > 4) {
    // Each clause's count and its word: "4 answered, 1 waiting".
    badge = badge.split(/\s*,\s*/).map((clause) => clause.split(/\s+/).slice(0, 2).join(' ')).join(', ');
  }
  if (words(badge) > 4) {
    badge = inside.trim().split(/\s+/).slice(0, 2).join(' ');
  }

  return { label: label.trim(), badge, tone: toneOf(parts) };
}

/**
 * The findings section's links (the person, 2026-11-28), from workspace-rail.ts FindingsLinks, said as the workspace's
 * own links say them (UiLinkAction): a label and its pill, what the pill counts in the accessible name and tooltip.
 * - "Your threads", while the person has threads on the pull request, with the pill the workspace's Your threads link
 *   carries: its title (rail-titles.mjs threadsTitle, from the same counts) through linkLabelOf, so the words and the
 *   tone are the same ("2 answered, 1 waiting", amber while one waits). To the workspace's Your threads section at the
 *   first new reply, else the first unresolved one.
 * - "Comments", once they have reviewed: "3 new" for what was said outside their threads since, none when nothing
 *   was; to the pull request view's conversation under "Not in your threads", else the conversation.
 * `{ id, label, badge, tone, name, target }`, `target` a workspace section (`section`, `focus`) or a pull request view
 * focus (`pr`) for a host without one.
 */
export function findingsLinkRows(links) {
  const rows = [];
  const t = links?.threads;

  if (t?.all) {
    const { title, parts } = threadsTitle(t.answered, t.waiting, t.fresh);
    const pill = linkLabelOf(title, parts);

    rows.push({
      id:     'threads',
      label:  pill.label,
      badge:  pill.badge,
      tone:   pill.tone,
      name:   title,
      target: { section: 'your-threads', focus: t.fresh ? 'first-new' : 'first-unresolved', pr: 'first:needs-you' },
    });
  }
  if (typeof links?.outside === 'number') {
    const n = links.outside;

    rows.push({
      id:     'comments',
      label:  'Comments',
      badge:  n ? `${ n } new` : '',
      tone:   n ? 'attention' : 'default',
      name:   `Comments (${ n ? `${ n } new outside your threads since your review` : 'nothing new outside your threads since your review' })`,
      target: { pr: n ? 'filter:outside' : 'tab:conversation' },
    });
  }

  return rows;
}
