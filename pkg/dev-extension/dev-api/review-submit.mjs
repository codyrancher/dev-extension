// A review's findings posted to GitHub as one review, and stamped submitted, exactly once (step 14 of
// the data-model refactor, CO-9).
//
// Before step 14 the page did it: it read the comments, anchored them, uploaded their evidence, POSTed
// the review, then PUT `submitted_at` on each comment one at a time. A tab closed, a dropped connection
// or a dev-api restart anywhere in that last loop left the review on GitHub and some findings still
// unsubmitted, and pressing Submit again posted those a second time. Each PUT also moved the comments'
// revision, so the rail re-read its whole column once per finding.
//
// Now dev-api does all of it in one route, POST /my-work/pr/{owner}/{name}/{n}/review/submit, in the
// document's turn (review-docs.mjs), so two presses in one process take turns and the second finds
// nothing left to send. What makes a retry after a crash safe is the idempotency key:
//
//   1. The key is a hash of the repository, the number and the findings being sent (each id with when
//      it was filed), so the same submission always has the same key.
//   2. Before anything is uploaded, `submit.json` records the submission as pending: the key and the
//      ids. Just before the POST it records `postedAt`.
//   3. The review's body carries the key as an HTML comment (`<!-- dev-review: <key> -->`), which
//      GitHub keeps and does not show.
//   4. After GitHub answers, every finding sent is stamped (submitted_at, the review's id and the key)
//      in one write of comments.json, and `submit.json` records the review as the last one made.
//
// A process that dies between 3 and 4 leaves the submission pending with `postedAt`. The next submit
// of that document - a retry, or anyone's press - finds it and reads the pull request's reviews on
// GitHub for one carrying the key before it posts anything: found, the findings are stamped with that
// review and nothing is posted; not found, it waits until SETTLE after `postedAt` (GitHub's lists can
// trail its writes by seconds) and looks again, and only then submits afresh. A pending submission
// without `postedAt` never reached GitHub, and is simply started again. A refusal from GitHub (a 4xx)
// posted nothing, so it clears the pending submission; any other failure of the POST leaves it, and
// the answer says that submitting again checks first.
//
// Plain JavaScript with its dependencies passed in (the disk, GitHub, the evidence), so tests run it
// against a fake GitHub with a crash between the post and the stamp. Inlined into dev-api's bundle:
// every top-level name is `reviewSubmit*` or `REVIEW_SUBMIT_*`.
import { diffAnchors, resolveAnchors, lostMessage } from '../review-anchors.mjs';

/** What a review may say of the pull request. */
export const REVIEW_SUBMIT_EVENTS = ['COMMENT', 'APPROVE', 'REQUEST_CHANGES'];

/** How long after a POST a review missing from GitHub's list may still be on its way. */
export const REVIEW_SUBMIT_SETTLE_MS = 20_000;

/** How many pages of a pull request's reviews are read looking for a key, 100 a page. */
export const REVIEW_SUBMIT_PAGES = 30;

/** How much of a text attachment goes into the comment: the tail, where a log's reason is. */
const REVIEW_SUBMIT_MAX_INLINE = 4_000;

/** The largest text attachment read at all; a bigger one is named rather than inlined. */
const REVIEW_SUBMIT_MAX_READ = 8 * 1024 * 1024;

/** Text attachments by extension, and the fence each is shown in. */
const REVIEW_SUBMIT_CODE_LANG = {
  '.ts': 'ts', '.js': 'js', '.mjs': 'js', '.vue': 'vue', '.json': 'json', '.yaml': 'yaml', '.yml': 'yaml', '.sh': 'bash', '.log': 'text', '.txt': 'text', '.md': 'md',
};

const REVIEW_SUBMIT_ATTACH_MARKER = /\[\[attach:([^\]]+)\]\]/g;
/** A fenced block, to its end or the text's, and a run of inline code: a suggestion's is somebody's source, kept to the letter. */
const REVIEW_SUBMIT_CODE = /^[ \t>]*(?<fence>`{3,}|~{3,})[^`\n]*$(?:\n(?![ \t>]*\k<fence>)[^\n]*)*(?:\n[^\n]*)?|(?<!`)(?<ticks>`+)(?!`)(?:(?!\n[ \t]*\n)[^])+?(?<!`)\k<ticks>(?!`)/;
/** A recording: its marker, or an address outside link and image syntax, with the space and the full stop around it. */
const REVIEW_SUBMIT_VIDEO = /\s*(?<![([<"=/`])(?<video>\[\[attach:[^\]\n]+\.(?:webm|mp4|mov)\]\]|https?:\/\/[^\s)\]]+\.(?:webm|mp4|mov)|https:\/\/github\.com\/user-attachments\/assets\/[0-9a-f-]+)(?![)\]"])[.,;]?\s*/;
const REVIEW_SUBMIT_CODE_OR_VIDEO = new RegExp(`${ REVIEW_SUBMIT_CODE.source }|${ REVIEW_SUBMIT_VIDEO.source }`, 'gim');

/** Every recording in `text` a paragraph of its own, the only place GitHub draws a player for its address; none in code. */
function reviewSubmitVideosApart(text) {
  return String(text || '').replace(REVIEW_SUBMIT_CODE_OR_VIDEO, (whole, ...rest) => (rest.at(-1).video ? `\n\n${ rest.at(-1).video }\n\n` : whole)).trim();
}

/** The idempotency key as the review's body carries it. */
export function reviewSubmitMarker(key) {
  return `<!-- dev-review: ${ key } -->`;
}

/** The key of one submission: the same findings of the same pull request always make the same key. */
export function reviewSubmitKey(hash, repo, num, comments) {
  const what = comments.map((c) => `${ c.id }@${ c.created_at || '' }`).sort().join(',');

  return `r${ hash(`${ String(repo).toLowerCase() }#${ Number(num) }|${ what }`).slice(0, 24) }`;
}

function reviewSubmitFailure(status, message, extra = {}) {
  return Object.assign(new Error(message), { status, ...extra });
}

/**
 * Which upload of how many is going, kept in the pending record a watching page reads, so a post with
 * screenshots says "Uploading 2 of 4" rather than looking stuck: a function of each file's name, called
 * just before it goes. `resolved` is the comments being sent; the record the POST writes next is the
 * plain one, so the count goes with the uploads.
 */
export function reviewSubmitUploading(docs, { repo, num, pending, last, resolved, evidence }) {
  const of = resolved.flatMap(({ comment }) => (Array.isArray(comment.attachments) ? comment.attachments : []))
    .filter((a) => /^(image|video)$/.test(evidence(a, num).kind)).length;
  let n = 0;

  return (name) => docs.write(repo, num, 'submit.json', { pending: { ...pending, uploading: { n: ++n, of, name } }, last });
}

/**
 * @param {object} deps
 * @param {object} deps.docs The review documents (review-docs.mjs): read, write, turn.
 * @param {(text: string) => string} deps.hash A hex digest.
 * @param {(repo: string, num: number) => Promise<object[]>} deps.files The pull request's files, as GitHub lists them.
 * @param {(repo: string, num: number, page: number) => Promise<object[]>} deps.reviews One page of its reviews, 100 a page.
 * @param {(repo: string, num: number, body: object) => Promise<object>} deps.post POST the review; GitHub's answer. A 4xx throws with `status`.
 * @param {(attachment: object, num: number) => { name: string, kind: string, file: string|null }} deps.evidence Where an attachment is, and what it is.
 * @param {(file: string, max: number) => string} deps.readText A text file, at most `max` bytes of it (the tail).
 * @param {(file: string, repo: string, num: number) => Promise<string>} deps.upload An image or recording onto GitHub's CDN: its href.
 * @param {() => number} [deps.now]
 * @param {(ms: number) => Promise<void>} [deps.sleep]
 * @param {number} [deps.settleMs]
 */
export function reviewSubmitFor({
  docs, hash, files, reviews, post, evidence, readText, upload,
  now = () => Date.now(), sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), settleMs = REVIEW_SUBMIT_SETTLE_MS,
}) {
  const iso = (ms) => new Date(ms).toISOString();

  /** The review on GitHub that carries `key`, or null when none of its reviews does. */
  async function findPosted(repo, num, key) {
    const mark = reviewSubmitMarker(key);

    for (let page = 1; page <= REVIEW_SUBMIT_PAGES; page++) {
      const list = await reviews(repo, num, page);

      if (!Array.isArray(list)) {
        return null;
      }
      const found = list.find((r) => String(r?.body || '').includes(mark));

      if (found) {
        return found;
      }
      if (list.length < 100) {
        return null;
      }
    }

    return null;
  }

  /**
   * One comment's body with its evidence: text inlined and folded, images and recordings uploaded.
   * `uploading` hears the name of each file just before it goes, so the submission can say which it is on.
   */
  async function bodyWithEvidence(c, repo, num, uploading = () => {}) {
    const items = Array.isArray(c.attachments) ? c.attachments : [];
    let body = reviewSubmitVideosApart(c.body);
    const trailing = [];

    for (const raw of items) {
      const item = evidence(raw, num);
      const ext = item.name.slice(item.name.lastIndexOf('.')).toLowerCase();
      let embed = '';

      if (REVIEW_SUBMIT_CODE_LANG[ext] && item.file) {
        const text = readText(item.file, REVIEW_SUBMIT_MAX_READ);

        if (text) {
          const kept = text.length <= REVIEW_SUBMIT_MAX_INLINE ? text : text.slice(-REVIEW_SUBMIT_MAX_INLINE);
          const trimmed = kept.length < text.length
            ? `_The last ${ kept.length } of ${ text.length } characters of \`${ item.name }\`; the whole file is in the workspace at \`${ raw.path }\`._\n\n`
            : '';

          // Longer than any fence in the text, which would otherwise end this one.
          const fence = '`'.repeat(Math.max(3, ...(kept.match(/`{3,}/g) || []).map((run) => run.length + 1)));

          embed = `${ trimmed }<details><summary>${ item.name }</summary>\n\n${ fence }${ REVIEW_SUBMIT_CODE_LANG[ext] }\n${ kept }\n${ fence }\n\n</details>`;
        }
      }
      if (!embed && (item.kind === 'image' || item.kind === 'video')) {
        if (!item.file) {
          throw reviewSubmitFailure(409, `The evidence on one comment is gone: \`${ raw.path }\` is no longer in the workspace. Re-record it or remove it from the comment, then submit again.`);
        }
        let href = '';

        uploading(item.name);
        try {
          href = await upload(item.file, repo, num);
        } catch (e) {
          throw reviewSubmitFailure(502, `${ item.name } could not be uploaded to GitHub, so nothing was submitted: ${ e?.message || e }`);
        }
        if (!href) {
          throw reviewSubmitFailure(502, `${ item.name } could not be uploaded to GitHub, so nothing was submitted.`);
        }
        embed = item.kind === 'image' ? `![${ item.name }](${ href })` : href;
      }
      if (!embed) {
        embed = `_${ item.kind } \`${ item.name }\`, recorded in the workspace at \`${ raw.path }\`_`;
      }
      let used = false;

      body = body.replace(REVIEW_SUBMIT_ATTACH_MARKER, (whole, ref) => {
        if (ref.trim() !== item.name && ref.trim() !== raw.path) {
          return whole;
        }
        used = true;

        return embed;
      });
      if (!used) {
        trailing.push(embed);
      }
    }

    return trailing.length ? `${ body }\n\n${ trailing.join('\n\n') }` : body;
  }

  /** Every finding in `ids` stamped as sent with `review`, in one write; the submission recorded as the last. */
  function stamp(repo, num, pending, review, by, already) {
    const at = review?.submitted_at || iso(now());
    const ids = new Set(pending.ids);
    const comments = (docs.read(repo, num, 'comments.json') || []).map((c) => {
      if (!ids.has(c.id) || c.submitted_at) {
        return c;
      }
      const sent = {
        ...c, submitted_at: at, review_id: review?.id ?? null, review_key: pending.key, updated_at: iso(now()),
      };

      if (by) {
        sent.submitted_by = by;
      } else {
        delete sent.submitted_by;
      }

      return sent;
    });
    const last = {
      key: pending.key, reviewId: review?.id ?? null, url: review?.html_url || null, event: pending.event, ids: pending.ids, at, ...(by ? { by } : {}), moved: pending.moved || [],
    };

    docs.write(repo, num, 'comments.json', comments);
    docs.write(repo, num, 'submit.json', { pending: null, last });

    return {
      url: last.url, posted: pending.ids.length, moved: last.moved, reviewId: last.reviewId, key: pending.key, already,
    };
  }

  /** A pending submission from an earlier attempt: the review it made, if it made one; null when it made none. */
  async function settle(repo, num, pending) {
    if (!pending.postedAt) {
      return null;
    }
    let found = await findPosted(repo, num, pending.key);
    const wait = Date.parse(pending.postedAt) + settleMs - now();

    if (!found && wait > 0) {
      await sleep(wait);
      found = await findPosted(repo, num, pending.key);
    }

    return found;
  }

  async function submitNow({
    repo, num, event, note, by, key: askedKey,
  }) {
    const state = docs.read(repo, num, 'submit.json') || {};
    const last = state.last || null;

    if (state.pending?.key && Array.isArray(state.pending.ids)) {
      const posted = await settle(repo, num, state.pending);

      if (posted) {
        return stamp(repo, num, state.pending, posted, by, true);
      }
      // It never reached GitHub, or GitHub has no review carrying its key: nothing was posted.
      docs.write(repo, num, 'submit.json', { pending: null, last });
    }
    // A skipped finding (approved without comments) stays unposted until it is restored.
    const comments = (docs.read(repo, num, 'comments.json') || []).filter((c) => !c.submitted_at && c.status !== 'skipped');

    if (!comments.length) {
      if (askedKey && last?.key === askedKey) {
        return {
          url: last.url, posted: last.ids.length, moved: last.moved || [], reviewId: last.reviewId, key: last.key, already: true,
        };
      }
      throw reviewSubmitFailure(409, 'There are no comments to submit.');
    }
    const unready = comments.filter((c) => c.status !== 'approved');

    if (unready.length) {
      throw reviewSubmitFailure(409, `${ unready.length } comment${ unready.length === 1 ? ' is' : 's are' } still pending. Mark them good, or delete them, before submitting.`);
    }
    const key = reviewSubmitKey(hash, repo, num, comments);
    const pending = {
      key, ids: comments.map((c) => c.id), event, at: iso(now()),
    };
    const clear = () => docs.write(repo, num, 'submit.json', { pending: null, last });

    docs.write(repo, num, 'submit.json', { pending, last });

    let review;

    try {
      // Where each comment may land, settled before anything is uploaded: GitHub refuses a whole
      // review over one line its diff does not have, and does not say which.
      const { resolved, moved, lost } = resolveAnchors(comments, diffAnchors(await files(repo, num) || []));

      if (lost.length) {
        throw reviewSubmitFailure(422, lostMessage(lost));
      }
      // Every piece of evidence before the review: one that fails takes the submit with it, because a
      // review that lands without its evidence cannot be mended - its comments are public by then.
      const sent = [];
      const uploading = reviewSubmitUploading(docs, {
        repo, num, pending, last, resolved, evidence,
      });

      for (const { comment, anchor } of resolved) {
        sent.push({ ...comment, anchor, body: await bodyWithEvidence(comment, repo, num, uploading) });
      }
      const said = [reviewSubmitVideosApart(note), ...sent.filter((c) => !c.path).map((c) => c.body)].filter(Boolean).join('\n\n');

      pending.moved = moved;
      pending.postedAt = iso(now());
      docs.write(repo, num, 'submit.json', { pending, last });
      review = await post(repo, num, {
        event,
        body:     `${ said ? `${ said }\n\n` : '' }${ reviewSubmitMarker(key) }`,
        comments: sent.filter((c) => c.path).map((c) => ({
          path: c.path,
          line: c.anchor.line ?? undefined,
          side: c.anchor.side,
          ...(c.anchor.start_line ? { start_line: c.anchor.start_line, start_side: c.anchor.side } : {}),
          body: c.body,
        })),
      });
    } catch (e) {
      const status = Number(e?.status) || 500;

      // Refused, or never sent: nothing is on GitHub, so nothing is pending.
      if (!pending.postedAt || (status >= 400 && status < 500)) {
        clear();
        throw e;
      }
      throw reviewSubmitFailure(502, `GitHub may or may not have taken the review (${ e?.message || e }). Submitting again looks for it on the pull request before posting anything.`, { pending: key });
    }

    return stamp(repo, num, pending, review, by, false);
  }

  /**
   * Submit the approved findings of `repo`#`num` as one review: `{ url, posted, moved, reviewId, key,
   * already }`. `already` is true when the review was found already posted and only stamped, or when
   * `key` names the submission that was last made and nothing is left to send.
   */
  function submit({
    repo, num, event = 'COMMENT', note = '', by = '', key = '',
  }) {
    if (!REVIEW_SUBMIT_EVENTS.includes(event)) {
      return Promise.reject(reviewSubmitFailure(400, `event is one of ${ REVIEW_SUBMIT_EVENTS.join(', ') }`));
    }

    return docs.turn(repo, num, () => submitNow({
      repo, num: Number(num), event, note: String(note || '').slice(0, 60_000), by, key: String(key || ''),
    }));
  }

  return { submit, findPosted };
}
