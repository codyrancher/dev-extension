/**
 * How a comment or reply reads on GitHub, as one stored profile (2026-11-20).
 *
 * The rules are corrections the person typed again and again ("1-2 sentences", "no commit IDs, class names",
 * "don't say you agree", "remove the suggested command"): the skills had them as a rule file and a lint script,
 * and the review panel, where findings and replies are marked good, had nothing. dev-api keeps the profile
 * (GET/PUT /comment-style, edited in Settings) and checks a body against it (POST /comment-style/check, which the
 * skills' comment-lint.mjs asks); the panel checks each finding and drafted reply with the same function. The
 * checks are comment-lint.mjs's, so a body reads the same wherever it is checked.
 */

export const COMMENT_STYLE_DEFAULT = {
  maxSentences: 2,
  maxChars:     230,
  noShas:       true,
  noClassNames: true,
  noAgreeing:   true,
  noCommands:   true,
  noEmDash:     true,
  videoOwnLine: true,
};

/** The switches, with what each one says, for Settings. */
export const COMMENT_STYLE_RULES = [
  { key: 'noShas', label: 'No commit IDs: say what changed, not where' },
  { key: 'noClassNames', label: 'No class or selector names' },
  { key: 'noAgreeing', label: 'State how it was addressed; don\'t agree with it ("good catch", "you\'re right")' },
  { key: 'noCommands', label: 'No suggested commands or scripts: the reader derives their own' },
  { key: 'noEmDash', label: 'No em dashes' },
  { key: 'videoOwnLine', label: 'A video link on a line of its own, blank lines around it' },
];

/** A stored profile with every key there and each value in range: what is kept and what is checked against. */
export function commentStyleOf(stored) {
  const s = stored && typeof stored === 'object' ? stored : {};
  const out = { ...COMMENT_STYLE_DEFAULT };
  const count = (v, lo, hi, d) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Math.round(Number(v)))) : d);

  out.maxSentences = count(s.maxSentences, 0, 20, COMMENT_STYLE_DEFAULT.maxSentences);
  out.maxChars = count(s.maxChars, 0, 5000, COMMENT_STYLE_DEFAULT.maxChars);
  for (const { key } of COMMENT_STYLE_RULES) {
    if (typeof s[key] === 'boolean') {
      out[key] = s[key];
    }
  }

  return out;
}

/** What a reader sees of a body: no code blocks, attachments, images or URLs, links as their words. */
function commentStyleVisible(body) {
  return String(body || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[\[attach:[^\]]+\]\]/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Each way a body breaks the profile, as a line that names the rule and quotes what tripped it; [] for none.
 * `review` is for a review finding, which may carry a suggestion block. A limit of 0 is no limit.
 */
export function commentStyleProblems(body, style = COMMENT_STYLE_DEFAULT, { review = false } = {}) {
  const st = commentStyleOf(style);
  const raw = String(body || '');
  const out = [];
  const text = commentStyleVisible(raw);
  const sentences = text.split(/(?<=[.!?])\s+(?=[A-Z`"(])/).filter((s) => s.trim().length > 2);
  const noUrls = raw.replace(/https?:\/\/\S+/g, ' ');
  const hit = (on, rule, m) => on && m && out.push(`${ rule }: "${ String(m[0]).slice(0, 80) }"`);

  if (st.maxSentences && sentences.length > st.maxSentences) {
    out.push(`${ sentences.length } sentences: keep it to ${ st.maxSentences === 1 ? '1' : `1-${ st.maxSentences }` }`);
  }
  if (st.maxChars && text.length > st.maxChars) {
    out.push(`${ text.length } characters of visible text: aim for about ${ st.maxChars }`);
  }
  hit(st.noShas, 'commit ID (say what changed, not where)', noUrls.match(/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/));
  hit(st.noShas, 'commit reference', raw.match(/\b(pushed|fixed|addressed|done) in `?[0-9a-f]{7,}`?|\bin commit\b/i));
  hit(st.noClassNames, 'class or selector name', raw.match(/`\.[a-z][\w-]*`|`[a-z]+(?:-[a-z]+){2,}`/));
  hit(st.noAgreeing, 'agreeing instead of stating what was done', raw.match(/\b(I agree|agreed|good (catch|call|point)|you'?re right|great (catch|point|suggestion)|makes sense)\b/i));
  hit(st.noCommands, 'suggested command or script (let the reviewer derive it)', raw.match(/```(?:bash|sh|shell|console|js|ts)?\n[\s\S]*?```/));
  hit(st.noEmDash, 'em dash', raw.match(/—/));
  hit(st.noCommands && !review, 'suggestion block', raw.match(/```suggestion/));
  if (st.videoOwnLine) {
    for (const m of raw.matchAll(/\S*(\[\[attach:[^\]]+\.(webm|mp4|mov)\]\]|https:\/\/github\.com\/user-attachments\/assets\/[0-9a-f-]+|https?:\/\/\S+\.(webm|mp4|mov))\S*/g)) {
      const before = raw.slice(0, m.index);
      const after = raw.slice(m.index + m[0].length);

      if (!/(^|\n\n)$/.test(before) || !/^(\n\n|\s*$)/.test(after)) {
        out.push(`video link not on a line of its own with blank lines around it: "${ m[0].slice(0, 60) }"`);
      }
    }
  }

  return out;
}
