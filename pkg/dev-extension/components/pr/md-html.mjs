// GitHub's markdown as GitHub draws it, for diff.ts renderMd: what a pull request's description, a comment or an issue
// holds once marked has turned it into HTML.
//
// Three passes, each about one way the page used to differ from GitHub:
//   - allowHtml: the HTML an author wrote (`<details>`, `<img width>`, `<br>`, `<sub>`, Dependabot's release notes) is
//     kept as far as GitHub's own sanitizer keeps it. Every tag is rebuilt from the attributes allowed for it, so
//     nothing that runs, styles or forms (`<script>`, `on*=`, `style`, `<input>`) gets through; it used to be dropped
//     whole, which lost every screenshot pasted as `<img>` and every folded section with its summary.
//   - finishMd: the rendered document itself: task-list items marked so their box takes the bullet's place, GitHub's
//     `> [!NOTE]` alerts, links and pictures only to http(s) (mailto for a link), every element closed where it
//     opened, and one `md-doc` wrapper that UiRichText spaces as a document.
//   - githubRefs: GitHub's references in the text (`#12`, `owner/repo#12`, `@login`, `@org/team`) as links, its own
//     issue and pull request addresses shown short as it shows them, and relative links read against the repository.
//
// Plain JavaScript and no imports, so `node --test` loads it directly (tests/md-html.test.mjs).

/** The elements GitHub keeps in a comment (html-pipeline's sanitizer), less what nothing here can draw. */
const KEEP = new Set([
  'a', 'abbr', 'b', 'bdo', 'blockquote', 'br', 'caption', 'cite', 'code', 'dd', 'del', 'details', 'dfn', 'div', 'dl',
  'dt', 'em', 'figcaption', 'figure', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'i', 'img', 'ins', 'kbd', 'li', 'mark',
  'ol', 'p', 'pre', 'q', 'rp', 'rt', 'ruby', 's', 'samp', 'small', 'span', 'strike', 'strong', 'sub', 'summary', 'sup',
  'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'tt', 'u', 'ul', 'var', 'wbr',
]);

/** Elements with no end tag. */
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);

/** Elements whose end tag HTML lets the next element imply: never closed here, so no empty one is made. */
const IMPLIED_END = new Set(['p', 'li', 'dt', 'dd', 'tr', 'td', 'th', 'thead', 'tbody', 'tfoot', 'caption', 'rt', 'rp']);

/** Elements dropped with everything in them: what is inside is code or chrome, never the author's text. */
const DROP_WHOLE = /<(script|style|textarea|title|iframe|noscript|template|xmp|noembed|noframes|object|select|svg|math)\b[\s\S]*?<\/\1\s*>/gi;

/** A comment, or one tag with its attributes. */
const TAG = () => /<!--[\s\S]*?(?:-->|$)|<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^\s"'>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*\/?>/g;
const ATTR = () => /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

const ALIGNED = new Set(['p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'td', 'th']);

/** Each attribute kept, as a check of its value: the value to write, `true` for one with no value, or null to drop it. */
const ATTRS = {
  title:   () => (v) => v,
  dir:     () => (v) => (/^(ltr|rtl|auto)$/i.test(v) ? v.toLowerCase() : null),
  align:   (tag) => ALIGNED.has(tag) && ((v) => (/^(left|right|center|justify)$/i.test(v) ? v.toLowerCase() : null)),
  href:    (tag) => tag === 'a' && ((v) => (safeUrl(v, 'a') ? v : null)),
  src:     (tag) => tag === 'img' && ((v) => (safeUrl(v, 'img') ? v : null)),
  alt:     (tag) => tag === 'img' && ((v) => v),
  width:   (tag) => tag === 'img' && size,
  height:  (tag) => tag === 'img' && size,
  colspan: (tag) => (tag === 'td' || tag === 'th') && count,
  rowspan: (tag) => (tag === 'td' || tag === 'th') && count,
  start:   (tag) => tag === 'ol' && count,
  type:    (tag) => tag === 'ol' && ((v) => (/^[1aAiI]$/.test(v) ? v : null)),
  value:   (tag) => tag === 'li' && count,
  open:    (tag) => tag === 'details' && (() => true),
};

function size(v) {
  const m = /^\s*(\d{1,4}(?:\.\d+)?)(px|%)?\s*$/.exec(v);

  return m ? `${ m[1] }${ m[2] === '%' ? '%' : '' }` : null;
}

function count(v) {
  return /^\s*\d{1,4}\s*$/.test(v) ? v.trim() : null;
}

/** An attribute's text as the page reads it: entities decoded, so a scheme spelled with them is seen for what it is. */
function decode(text) {
  return String(text || '')
    .replace(/&#x([0-9a-f]+);?/gi, (m, hex) => String.fromCodePoint(Math.min(parseInt(hex, 16), 0x10ffff)))
    .replace(/&#(\d+);?/g, (m, dec) => String.fromCodePoint(Math.min(Number(dec), 0x10ffff)))
    .replace(/&(quot|apos|lt|gt|nbsp|colon|tab|newline|amp);/gi, (m, name) => ({
      quot: '"', apos: '\'', lt: '<', gt: '>', nbsp: ' ', colon: ':', tab: '\t', newline: '\n', amp: '&',
    }[name.toLowerCase()]));
}

function attrText(text) {
  return String(text).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Whether a link (`a`) or a picture (`img`) may point here: http(s), mailto for a link, or no scheme at all. The
 * browser ignores whitespace and control characters in a scheme (`java\tscript:`), so they are taken out first.
 */
export function safeUrl(url, tag = 'a') {
  const bare = String(url || '').replace(/[\u0000- \u007f]+/g, '');
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(bare)?.[1]?.toLowerCase();

  return !scheme || scheme === 'http' || scheme === 'https' || (scheme === 'mailto' && tag === 'a');
}

/** One tag the author wrote, rebuilt from what GitHub keeps of it; '' for one it does not keep. */
function keptTag(whole, close, rawName, attrs) {
  if (whole.startsWith('<!--')) {
    return '';
  }
  const name = rawName.toLowerCase();

  if (!KEEP.has(name)) {
    return '';
  }
  if (close) {
    return VOID.has(name) ? '' : `</${ name }>`;
  }
  const kept = new Map();

  for (const a of String(attrs || '').matchAll(ATTR())) {
    const key = a[1].toLowerCase();
    const check = !kept.has(key) && Object.hasOwn(ATTRS, key) && ATTRS[key](name);
    const value = check ? check(decode(a[2] ?? a[3] ?? a[4] ?? '')) : null;

    if (value === true) {
      kept.set(key, key);
    } else if (value !== null && value !== undefined && check) {
      kept.set(key, `${ key }="${ attrText(value) }"`);
    }
  }
  if (name === 'img' && !kept.has('src')) {
    return '';
  }
  // A link's address first: renderMd opens every `<a href` in a new tab, the author's as marked's.
  const order = [...kept.keys()].sort((x, y) => (y === 'href') - (x === 'href'));

  return `<${ name }${ order.map((k) => ` ${ kept.get(k) }`).join('') }>`;
}

/**
 * The HTML an author wrote (a marked `html` token: one tag inline, or a whole block), as GitHub keeps it: allowed
 * elements rebuilt with their allowed attributes, comments and every other tag taken out, and a `<` that opens no tag
 * shown as one.
 */
export function allowHtml(raw) {
  const text = String(raw || '').replace(DROP_WHOLE, '');
  let out = '';
  let at = 0;

  for (const m of text.matchAll(TAG())) {
    out += text.slice(at, m.index).replace(/</g, '&lt;').replace(/>/g, '&gt;');
    out += keptTag(m[0], m[1], m[2] || '', m[3]);
    at = m.index + m[0].length;
  }

  return out + text.slice(at).replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Every element closed where it opened: a `</div>` nothing opened is dropped, and what is left open is closed at the
 * end. So an author's unclosed `<details>` or stray end tag cannot reach past the document's own wrapper.
 */
function balance(html) {
  const open = [];
  const out = html.replace(/<(\/?)([a-zA-Z][a-zA-Z0-9-]*)\b[^>]*>/g, (tag, close, rawName) => {
    const name = rawName.toLowerCase();

    if (VOID.has(name) || IMPLIED_END.has(name)) {
      return tag;
    }
    if (!close) {
      open.push(name);

      return tag;
    }
    const i = open.lastIndexOf(name);

    return i < 0 ? '' : open.splice(i).reverse().map((n) => `</${ n }>`).join('');
  });

  return out + open.reverse().map((n) => `</${ n }>`).join('');
}

const ALERTS = {
  note: 'Note', tip: 'Tip', important: 'Important', warning: 'Warning', caution: 'Caution',
};

/**
 * The document marked rendered, finished: links open in a new tab, a link or picture to anything but http(s) loses
 * its address (marked keeps `javascript:`), task-list items are marked, `> [!WARNING]` is an alert with its title,
 * every element is closed, GitHub's references are links when the repository is known, and the whole is one
 * `<div class="md-doc">`.
 */
export function finishMd(html, repo = '') {
  let out = String(html || '')
    .replace(/<a href/g, '<a target="_blank" rel="noopener" href')
    .replace(/<(a|img)\b([^>]*)>/gi, (tag, name, attrs) => {
      const url = /\s(href|src)="([^"]*)"/i.exec(attrs);

      if (!url || safeUrl(decode(url[2]), name.toLowerCase())) {
        return tag;
      }

      return name.toLowerCase() === 'img' ? '' : tag.replace(url[0], '');
    })
    .replace(/<li>(\s*(?:<p>)?\s*<input [^>]*type="checkbox")/g, '<li class="task-list-item">$1')
    .replace(/<blockquote>\s*<p>\[!(note|tip|important|warning|caution)\]\s*(<br>\s*|<\/p>)/gi, (m, kind, after) => {
      const k = kind.toLowerCase();

      return `<blockquote class="md-alert md-alert--${ k }"><p class="md-alert__title">${ ALERTS[k] }</p>${ after.startsWith('<br') ? '<p>' : '' }`;
    });

  out = balance(out);

  return `<div class="md-doc">${ repo ? githubRefs(out, repo) : out }</div>`;
}

const REF_LINK = 'target="_blank" rel="noopener noreferrer"';
const LOGIN = '[A-Za-z\\d](?:[A-Za-z\\d]|-(?=[A-Za-z\\d])){0,38}';
/** `owner/repo#12`, `#12`, `@login` or `@org/team`, after the start, a space or an opening bracket. */
const REF = () => new RegExp(`(^|[\\s(\\[])(?:([A-Za-z\\d][\\w.-]*/[\\w.-]+)#(\\d+)|#(\\d{2,7})|@(${ LOGIN })(?:/([A-Za-z\\d][\\w-]*))?)(?![\\w-])`, 'g');

/** GitHub's references in a run of text, as links; `repo` is the one a bare `#12` is in. */
function refLinks(text, repo) {
  return text.replace(REF(), (m, before, other, otherN, n, login, team) => {
    if (other) {
      return `${ before }<a href="https://github.com/${ other }/issues/${ otherN }" ${ REF_LINK }>${ other }#${ otherN }</a>`;
    }
    if (n) {
      return `${ before }<a href="https://github.com/${ repo }/issues/${ n }" ${ REF_LINK }>#${ n }</a>`;
    }
    const href = team ? `https://github.com/orgs/${ login }/teams/${ team }` : `https://github.com/${ login }`;

    return `${ before }<a class="md-mention" href="${ href }" ${ REF_LINK }>@${ login }${ team ? `/${ team }` : '' }</a>`;
  });
}

const ANCHORS = { issuecomment: 'comment', discussion_r: 'comment', pullrequestreview: 'review' };

/**
 * GitHub's references in rendered markdown: in the text outside links and code, `#12` (into `repo`), `owner/repo#12`,
 * `@login` and `@org/team` are links; an issue or pull request address written out is shown short, as GitHub shows it
 * (`#12`, `owner/repo#12`, `#12 (comment)`); and a relative link or picture is read against the repository's pull
 * requests, which is where a browser on GitHub reads it from.
 */
export function githubRefs(html, repo) {
  const base = `https://github.com/${ repo }/pull/`;
  const resolved = String(html || '').replace(/<(a|img)\b([^>]*?)\s(href|src)="([^"]*)"/gi, (tag, name, before, key, value) => {
    const url = decode(value);

    if (!url || /^[a-z][a-z0-9+.-]*:/i.test(url)) {
      return tag;
    }
    // An anchor in the document: its target is GitHub's page, which has no address here.
    if (url.startsWith('#')) {
      return `<${ name }${ before }`;
    }
    try {
      return `<${ name }${ before } ${ key }="${ attrText(new URL(url, base).href) }"`;
    } catch {
      return tag;
    }
  });
  const short = resolved.replace(
    /(<a [^>]*href="https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(?:issues|pull)\/(\d+)(?:#(issuecomment-|discussion_r|pullrequestreview-)\d+)?"[^>]*>)(https:\/\/github\.com\/[^<]*)<\/a>/g,
    (m, open, where, n, anchor, label) => {
      if (!open.includes(`href="${ label }"`)) {
        return m;
      }
      const kind = anchor ? ANCHORS[anchor.replace(/-$/, '')] : '';

      return `${ open }${ where.toLowerCase() === String(repo).toLowerCase() ? '' : where }#${ n }${ kind ? ` (${ kind })` : '' }</a>`;
    },
  );
  let inside = 0;

  return short.split(/(<[^>]+>)/).map((part, i) => {
    if (i % 2) {
      const tag = /^<(\/?)(a|code|pre)\b/i.exec(part);

      if (tag) {
        inside = Math.max(0, inside + (tag[1] ? -1 : 1));
      }

      return part;
    }

    return inside ? part : refLinks(part, repo);
  }).join('');
}
