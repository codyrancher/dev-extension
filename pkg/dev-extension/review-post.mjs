// What posting a review records on GitHub, said before the press (onboarding P4, R27): every way to post carries it
// as its second line, and the face's is the footer's effect line and the confirmation's message. Pure, for tests.

/** What way `id` records for `n` findings: requestChanges, shipWithComments, postComments, or ship (without comments). */
export function postEffect(id, n) {
  const count = Number(n) || 0;
  const comments = `${ count } comment${ count === 1 ? '' : 's' }`;
  const findings = `${ count } finding${ count === 1 ? '' : 's' }`;

  return {
    requestChanges:   `Requests changes on GitHub with ${ comments }`,
    shipWithComments: `Approves on GitHub with ${ comments }`,
    postComments:     count ? `Comments on GitHub with ${ comments }, without a verdict` : 'Comments on GitHub without a verdict',
    ship:             count ? `Approves on GitHub. Your ${ findings } ${ count === 1 ? 'is' : 'are' } not posted` : 'Approves on GitHub',
  }[id] || '';
}

/** The face's effect line: what it records, on which pull request. */
export function postEffectLine(id, n, pr = 0) {
  const effect = postEffect(id, n);

  return effect ? `${ pr ? effect.replace('on GitHub', `on #${ pr } on GitHub`) : effect }.` : '';
}

/** "1 finding", "2 replies". */
export function postCount(n, one, many = `${ one }s`) {
  const count = Number(n) || 0;

  return `${ count } ${ count === 1 ? one : many }`;
}

/**
 * What sending `n` drafted replies records (dev-api's replyDraftsSend): one review of the person's whose event is
 * always COMMENT, so never a verdict; `rerequest` when review is asked for again after it.
 */
export function replyEffect(n, rerequest = false) {
  return `Comments on GitHub with ${ postCount(n, 'reply', 'replies') }, without a verdict${ rerequest ? ', then asks for review again' : '' }`;
}

/** What posting findings and drafted replies together as comments records: neither part carries a verdict. */
export function bothEffect(findings, replies) {
  return `Comments on GitHub with ${ postCount(findings, 'finding') } and ${ postCount(replies, 'reply', 'replies') }, without a verdict`;
}

/**
 * The box every review action asks with: what the review says at the top, above its line comments (GitHub's review
 * body). Optional, so an empty box is an answer and the review goes without one; asked with `askText`, which tells an
 * empty box from a cancel.
 */
export const REVIEW_NOTE_BOX = { input: true, optional: true, placeholder: 'Optional' };

/** Said under every review action's question: where the box's words go. */
export const REVIEW_NOTE_LINE = 'Anything you write here goes at the top of the review.';

/**
 * The question before the drafted replies go, `how` one of the face's sends ('send', 'sendRerequest' or
 * 'rerequest'): what appears on GitHub, that it carries no verdict, and that it cannot be taken back. 'rerequest'
 * sends nothing and says so.
 */
export function replySendQuestion(how, n, pr) {
  if (how === 'rerequest') {
    return {
      title:        `Re-request review on #${ pr }?`,
      message:      'GitHub notifies whoever reviewed last and puts it back in their review queue. The replies stay drafted.',
      confirmLabel: 'Re-request review',
    };
  }
  const one = Number(n) === 1;
  const then = how === 'sendRerequest' ? ' Then review is asked for again from whoever commented or asked for changes.' : '';

  return {
    title:        `Send ${ postCount(n, 'reply', 'replies') } on #${ pr }?`,
    message:      `${ one ? 'It goes' : 'They go' } to GitHub as one review of yours that comments, with no verdict: ${ one ? 'the reply' : 'each reply' } under what it answers.${ then } There is no unsending ${ one ? 'it' : 'them' }. ${ REVIEW_NOTE_LINE }`,
    confirmLabel: how === 'sendRerequest' ? 'Send and re-request' : 'Send',
    ...REVIEW_NOTE_BOX,
  };
}

/** The question before findings and replies go together as comments: both parts, their two reviews, no verdict. */
export function bothQuestion(pr, findings, replies) {
  return {
    title:        `Post ${ postCount(findings, 'finding') } and ${ postCount(replies, 'reply', 'replies') } to #${ pr }?`,
    message:      `Both go to GitHub as comments, with no verdict: one review of yours with the ${ Number(findings) === 1 ? 'finding' : 'findings' }, then one with the ${ Number(replies) === 1 ? 'reply' : 'replies' }, each under what it answers. There's no unposting. Anything you write here goes at the top of the ${ Number(findings) === 1 ? 'finding\'s' : 'findings\'' } review.`,
    confirmLabel: 'Post as comments',
    ...REVIEW_NOTE_BOX,
  };
}

/**
 * Findings and drafted replies posted as comments in one press. GitHub cannot hold a reply to an existing thread in
 * the REST review the findings go out in, so it is two writes: the findings first (review/submit with COMMENT, which
 * stamps each finding it posted), then the replies (reply-drafts/send, which drops each draft it sent and is COMMENT
 * whatever is asked). A part with nothing ready is skipped, and the replies never go after the findings failed, so a
 * second press posts only what is still unsent and nothing twice. `post(event)` and `send(opts)` are the two writes
 * (review-findings.ts postFindings, reviews.ts sendReplyDrafts). Answers what went and what to say.
 */
export async function postBothAsComments(pr, { findings = 0, replies = 0 } = {}, { post, send }) {
  const done = {
    findings: '', replies: 0, failed: '', notice: '',
  };
  const said = [];
  const stay = (n) => `The ${ Number(n) === 1 ? 'reply was' : 'replies were' } not sent and stay${ Number(n) === 1 ? 's' : '' } drafted`;
  const why = (e) => String(e?.message || e).replace(/\.+$/, '');

  if (findings > 0) {
    try {
      done.findings = String(await post('COMMENT') || '');
      said.push(done.findings);
    } catch (e) {
      done.failed = 'findings';
      done.notice = `The ${ findings === 1 ? 'finding was' : 'findings were' } not posted: ${ why(e) }.${ replies > 0 ? ` ${ stay(replies) }.` : '' }`;

      return done;
    }
  }
  if (replies > 0) {
    try {
      const answer = await send({});

      done.replies = Number(answer?.sent) || 0;
      said.push(`${ postCount(done.replies, 'reply', 'replies') } sent to PR #${ pr } as comments.${ answer?.url ? ` ${ answer.url }` : '' }`);
    } catch (e) {
      done.failed = 'replies';
      said.push(`${ stay(replies) }: ${ why(e) }.`);
    }
  }
  done.notice = said.join(' ');

  return done;
}
