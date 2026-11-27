/**
 * ── workspace design (2026-11-27) ── A section title as a review link says it: the name as the link's
 * text, and the count in its parentheses as a badge after it, at most four words, so a badge never holds
 * a sentence (the designer's check 8). `Your threads (4 answered, 1 waiting on the developer)` is
 * "Your threads" and "4 answered, 1 waiting"; the whole title stays the link's tooltip and the modal's
 * header. Plain, so tests/rail-links.test.mjs runs it as it is.
 */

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
