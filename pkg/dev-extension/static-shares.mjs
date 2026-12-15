/**
 * The Static site sheet's words and rows (2026-12-05): every share the workspace has, as one list, and two prompts
 * that ask its agent for one when it has none.
 *
 * The sheet used to build two shares itself, the branch's dashboard and its Storybook, with a card and a "Build and
 * share" button each. The person had moved to the shares an agent makes with the my-rancher-share and
 * my-storybook-share skills (their words: "I don't think we need these specific ones"), so the cards went. A share
 * the sheet built before is still listed, beside the agent's. Each row is its icon, its name and its link, and a
 * status word only while it is not serving (the person, the same day: "I don't think we need the open button or the
 * copy button since we have a link. We could also omit what created it."). Pure, for tests/static-share-sheet.test.mjs;
 * WorkspaceTools draws it.
 */

/** The sheet's copy (the sheet copy rule): one line on what it is, one on what it is for. */
export const STATIC_SHARE_COPY = {
  what: 'Static builds of this branch, each on a public link.',
  why:  'A reviewer opens one to try the change, in front of a real Rancher or in Storybook, without an account here.',
};

/**
 * A prompt that runs `skill`, as the rail's skill prompts are worded: "Use the X skill", never "/X", since a leading
 * slash typed into a running pane is swallowed as an unknown command.
 */
function skillPrompt(id, skill, title, does) {
  return {
    id, skill, title, text: `Use the ${ skill } skill to ${ does }`,
  };
}

/** What the sheet offers when nothing is shared, one prompt per skill that makes a share, after each skill's own description. */
export const SHARE_PROMPTS = [
  skillPrompt('rancher', 'my-rancher-share', 'Share the dashboard', 'share this branch\'s dashboard in front of a Rancher'),
  skillPrompt('storybook', 'my-storybook-share', 'Share Storybook', 'share this branch\'s Storybook'),
];

/** What a press on a prompt hands the rail: the `{ title, text }` its sendPrompt takes, as the pull request view's prompts do. */
export function sharePromptSent(prompt) {
  return { title: prompt.title, text: prompt.text };
}

const SITE_KINDS = [
  { kind: 'dashboard', label: 'Rancher dashboard', icon: 'icon-longhorn' },
  { kind: 'storybook', label: 'Storybook', icon: 'icon-folder' },
];

/** The word a share that is not serving shows beside its name: its link alone would not say it is still building or has failed. */
const NOT_SERVING = {
  building: { text: 'building', tone: 'attention' },
  failed:   { text: 'failed', tone: 'error' },
};

/**
 * Every share of the workspace, as the sheet lists them: the two the sheet used to build (`shares`, previews.ts's
 * previewState per kind), only where one exists, then each one an agent made (`agentMade`, previews.ts's agentShares).
 * Each row: `key`, `testid`, `title`, `icon`, `href` (the link, '' while it has no public name), `status`, and
 * `statusText`, `statusTone` and `statusTitle` for the word shown beside the name, all '' for a serving share. An
 * agent's share has no state to read (its App carries none), so it shows no word, as a serving one does.
 */
export function staticSites({ shares = {}, agentMade = [] } = {}) {
  const built = SITE_KINDS.filter(({ kind }) => shares[kind]?.exists).map(({ kind, label, icon }) => {
    const state = shares[kind];
    const status = state.state || 'building';
    const word = status === 'serving' ? null : (NOT_SERVING[status] || { text: status, tone: 'muted' });

    return {
      key:         `site:${ kind }`,
      testid:      `static-site-${ kind }`,
      title:       label,
      icon,
      href:        state.host ? `https://${ state.host }` : (state.url || ''),
      status,
      statusText:  word?.text || '',
      statusTone:  word?.tone || '',
      statusTitle: status === 'failed' ? (state.detail || '') : '',
    };
  });
  const theirs = agentMade.map((share) => ({
    key:         `agent:${ share.name }`,
    testid:      'static-site-agent',
    title:       share.suffix || share.name,
    icon:        'icon-globe',
    href:        share.url || '',
    status:      '',
    statusText:  '',
    statusTone:  '',
    statusTitle: '',
  }));

  return [...built, ...theirs];
}
