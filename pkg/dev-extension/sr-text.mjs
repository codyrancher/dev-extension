// Text written for a screen reader from parts, each of which may or may not already end a sentence: Next up's hidden
// card facts joined "starts your agent.. waiting 32 d." when a part kept its own full stop (the fresh-install test,
// L5). Pure, for node tests.

/**
 * The parts that say something, as sentences: each starts with a capital and ends with one stop, and a part's own
 * stop is not doubled.
 */
export function srSentences(parts) {
  return (parts || [])
    .map((part) => String(part ?? '').trim())
    .filter(Boolean)
    .map((part) => `${ part.charAt(0).toUpperCase() }${ part.slice(1) }`)
    .map((part) => (/[.!?…]$/.test(part) ? part : `${ part }.`))
    .join(' ');
}
