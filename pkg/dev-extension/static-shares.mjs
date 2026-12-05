/**
 * The Static site sheet's words and rows (2026-12-05): every share the workspace has, as one list, and two prompts
 * that ask its agent for one when it has none.
 *
 * The sheet used to build two shares itself, the branch's dashboard and its Storybook, with a card and a "Build and
 * share" button each. The person had moved to the shares an agent makes with the my-rancher-share and
 * my-storybook-share skills (their words: "I don't think we need these specific ones"), so the cards went. A share
 * the sheet built before is still listed, beside the agent's, with the Release it always had. Pure, for
 * tests/static-share-sheet.test.mjs; WorkspaceTools draws it.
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

const STATUS_TEXT = { building: 'building', serving: 'serving', failed: 'failed' };

const STATUS_TONE = { serving: 'done', building: 'attention', failed: 'error' };

/**
 * Every share of the workspace, as the sheet lists them: the two the sheet used to build (`shares`, previews.ts's
 * previewState per kind), only where one exists, then each one an agent made (`agentMade`, previews.ts's agentShares).
 * `ranchers` names the Rancher a built dashboard talks to. Each row: `key`, `title`, `icon`, `status` and its `tone`,
 * `href` to open, `facts` (UiFacts rows, the link first as `Address`), `kind` for a share Release takes down ('' for
 * an agent's, which is managed where it was made) and `agent`.
 */
export function staticSites({ shares = {}, agentMade = [], ranchers = [] } = {}) {
  const built = SITE_KINDS.filter(({ kind }) => shares[kind]?.exists).map(({ kind, label, icon }) => {
    const state = shares[kind];
    const status = state.state || 'building';
    const href = state.host ? `https://${ state.host }` : (state.url || '');
    const where = state.rancherUrl || '';
    const whereName = (ranchers.find((r) => r.url === where) || {}).name || '';
    const facts = [];

    if (href) {
      facts.push({ k: 'Address', v: href });
    }
    facts.push({ k: 'Talks to', v: whereName || where || 'nothing yet' });
    if (status === 'failed' && state.detail) {
      facts.push({ k: 'Why', v: state.detail });
    }

    return {
      key: `site:${ kind }`, testid: `static-site-${ kind }`, title: label, icon, status, statusText: STATUS_TEXT[status] || status, tone: STATUS_TONE[status] || 'muted', href, facts, kind, agent: false,
    };
  });
  const theirs = agentMade.map((share) => ({
    key:        `agent:${ share.name }`,
    testid:     'static-site-agent',
    title:      share.suffix || share.name,
    icon:       'icon-globe',
    status:     'agent',
    statusText: 'made by the agent',
    tone:       'muted',
    href:       share.url || '',
    facts:      [{ k: 'Address', v: share.url || '' }],
    kind:       '',
    agent:      true,
  }));

  return [...built, ...theirs];
}
