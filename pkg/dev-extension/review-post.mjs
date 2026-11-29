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

/** Why the person's own pull request is posted as comments only: GitHub refuses the other two there. */
export const OWN_PR_REASON = 'This is your own pull request. GitHub does not let you approve it or ask for changes on it, so these post as comments.';

/** The face's effect line: what it records, on which pull request. */
export function postEffectLine(id, n, pr = 0) {
  const effect = postEffect(id, n);

  return effect ? `${ pr ? effect.replace('on GitHub', `on #${ pr } on GitHub`) : effect }.` : '';
}
