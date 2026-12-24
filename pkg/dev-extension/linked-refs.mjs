/**
 * The issues a pull request says it closes, read off its description the way GitHub reads them:
 * one of its closing words - close, fix, resolve and their -s and -d forms - then `#123`,
 * `owner/name#123`, or the issue's own URL.
 *
 * What the workspace page links from its "For review" row, so a review workspace reaches the issue
 * the change is for without going through GitHub. Only these words: a description that merely
 * mentions an issue ("see #12") is not saying it fixes it, and linking every number in a pull
 * request's prose would put its whole history on the row.
 */
const CLOSING = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\b\s*:?\s+(?:https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/(\d+)|(?:([\w.-]+\/[\w.-]+))?#(\d+))/gi;

export function closingRefs(body, repo) {
  const seen = new Set();
  const refs = [];

  for (const m of String(body || '').matchAll(CLOSING)) {
    const owner = m[1] || m[3] || repo;
    const number = Number(m[2] || m[4]);
    const key = `${ String(owner).toLowerCase() }#${ number }`;

    if (owner && number > 0 && !seen.has(key)) {
      seen.add(key);
      refs.push({ repo: owner, number });
    }
  }

  return refs;
}

/** A closed issue's key in `filed`. */
export const refKey = (ref) => `${ ref.repo }#${ ref.number }`;

/**
 * Who filed the issues a pull request closes, each person once, with the issues they filed as `title`.
 * `filed` is `{ login, url }` by refKey; an issue not read has no entry.
 */
export function issueFilers(refs, filed) {
  const people = new Map();

  for (const ref of refs) {
    const by = filed[refKey(ref)];

    if (by) {
      people.set(by.login, { ...by, issues: [...(people.get(by.login)?.issues || []), `#${ ref.number }`] });
    }
  }

  return [...people.values()].map(({ login, url, issues }) => ({ login, url, title: `Filed ${ issues.join(', ') }` }));
}
