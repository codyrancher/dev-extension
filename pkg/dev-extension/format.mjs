// Shared formatting helpers used by both the page and bundled services (such as dev-api via stage-derive.mjs).

/** Formats a count with singular/plural noun, e.g. `plural(1, 'item')` -> `"1 item"`, `plural(2, 'reply', 'replies')` -> `"2 replies"`. */
export function plural(n, one, many = `${ one }s`) {
  return `${ n } ${ n === 1 ? one : many }`;
}
