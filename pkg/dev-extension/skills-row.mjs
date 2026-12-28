// Settings → Skills (onboarding P4, design 7.1 and 7.2, the administrator's column): one row that says where the
// agents' skills come from and whether they can be used, in ConnectionRow's shape, and the change sheet's words.
// From dev-api's GET /skills: `{ skills, repo, source, default, failure }` (source `chosen` or `default`, or since
// multi-user phase 2 `built-in`), or the error it answered. Pure, for node tests; components/connect/SkillsRow.vue
// draws it.

export const SKILLS_ROW_COPY = {
  name:      'Skills',
  // The sheet's one line on what a skills repository is, before what it is for (B3: it had only a field, empty).
  what:      'A skills repository is a GitHub repository of skills: the step-by-step instructions an agent follows.',
  why:       'Agents on this Rancher follow the skills in it when they fix an issue or review a pull request.',
  placeholder: 'owner/name',
  scope:     'Applies to everyone on this Rancher. Conversations that are already running keep the skills they started with.',
  field:     'Repository (owner/name)',
  none:      'Skills are the instructions an agent follows to fix an issue or review a pull request. This Rancher has none.',
  enterRepo: 'Enter a repository as owner/name.',
};

const SKILLS_ROW_REPO = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;

/** Whether `text` is shaped owner/name. */
export function skillsRowRepoOk(text) {
  return SKILLS_ROW_REPO.test(String(text || '').trim());
}

/** Where the repository came from, in the row's words. */
export function skillsRowSource(source) {
  return source === 'default' ? 'The default for Workbench' : 'Chosen on this Rancher';
}

/**
 * What keeps the skills from being read, from the status and message dev-api answered: `none` is set, or the one in use
 * has no `layout`, is `empty` or `missing`; no `token` yet; '' for a read that failed.
 */
function skillsFault({ status = 0, message = '' } = {}) {
  const text = String(message || '');

  if (Number(status) === 409 || /No skills repository is set/.test(text)) {
    return 'none';
  }
  if (/layout\.mjs/.test(text)) {
    return 'layout';
  }
  if (/has no skills/.test(text)) {
    return 'empty';
  }
  // external-services-api reads the repository with the person's GitHub token: before GitHub is connected there is none.
  if (/No GitHub token is set/i.test(text)) {
    return 'token';
  }

  return /could not resolve|would not send|Not Found|\b404\b|\b403\b/i.test(text) ? 'missing' : '';
}

/**
 * Why the skills cannot be used, in one sentence (design 7.3, S1 to S5 without "Nothing was started."). `repo` is the
 * one in use when known.
 */
export function skillsRowReason(failure, repo = '') {
  const known = repo || (/([A-Za-z0-9-]+\/[A-Za-z0-9._-]+)(?:@| has| could| would|:)/.exec(String(failure?.message || '')) || [])[1] || '';
  const named = known || 'The skills repository';
  const within = known || 'the skills repository';

  return {
    none:    SKILLS_ROW_COPY.none,
    layout:  `${ named } has no workspace layout (seed/layout.mjs), so Workbench cannot set up a workspace from it.`,
    empty:   `${ named } has no skills, so your agent would have nothing to follow.`,
    token:   `Connect GitHub first: Workbench reads the skills in ${ within } with your GitHub token.`,
    missing: `${ named } does not exist on GitHub, or your GitHub token cannot read it.`,
  }[skillsFault(failure)] || `Could not reach github.com from this Rancher to read the skills in ${ within }.`;
}

/**
 * The row: `{ id, name, statusText, tone, line, note, face, caret, repo }`, as ConnectionRow draws it. `answer` is
 * GET /skills' answer, or null with `failure` `{ status, message }` when it failed.
 */
export function skillsRowOf({ answer = null, failure = null } = {}) {
  const base = { id: 'skills', name: SKILLS_ROW_COPY.name };
  const useDefault = (def) => (def ? [{ id: 'use-default', label: `Use the default (${ def })` }] : []);

  // Multi-user phase 2 (design S11): each person's agents read the repository with that person's GitHub token, and one
  // that cannot read it gets the skills Workbench ships. They start, so it is not an error; it is said, with the repository.
  if (answer?.source === 'built-in') {
    const repo = answer.repo || '';
    const count = Array.isArray(answer.skills) ? answer.skills.length : 0;

    return {
      ...base,
      repo,
      statusText: 'Built-in skills',
      tone:       'attention',
      line:       [repo, count ? `${ count } built-in skill${ count === 1 ? '' : 's' }` : ''].filter(Boolean),
      note:       `Your GitHub token can't read ${ repo || 'the skills repository' }, so your agents use Workbench's built-in skills.`,
      face:       { id: 'check', label: 'Check now' },
      caret:      [{ id: 'change', label: 'Change the skills repository…' }, { id: 'open', label: 'Open skills' }],
    };
  }

  // A dev-api from before this release answers the skills with no repository: they are there, so they are ready.
  if (answer && (answer.repo || Array.isArray(answer.skills))) {
    const repo = answer.repo || '';
    const count = Array.isArray(answer.skills) ? answer.skills.length : 0;
    const github = { id: 'github', label: 'Open on GitHub', href: `https://github.com/${ repo }` };
    const fallback = answer.source === 'chosen' && answer.default && answer.default !== repo ? useDefault(answer.default) : [];

    if (answer.failure) {
      return {
        ...base,
        repo,
        statusText: 'Using a saved copy',
        tone:       'attention',
        line:       [repo, skillsRowSource(answer.source)],
        note:       'Could not reach github.com from this Rancher. Agents use the copy Workbench saved when it last read the repository.',
        face:       { id: 'check', label: 'Check now' },
        caret:      [{ id: 'change', label: 'Change the skills repository…' }, { id: 'open', label: 'Open skills' }],
      };
    }

    return {
      ...base,
      repo,
      statusText: 'Ready',
      tone:       'done',
      line:       [repo, skillsRowSource(answer.source), `${ count } skill${ count === 1 ? '' : 's' }`].filter(Boolean),
      note:       '',
      face:       { id: 'open', label: 'Open skills' },
      caret:      [{ id: 'check', label: 'Check now' }, { id: 'change', label: 'Change the skills repository…' }, ...(repo ? [github] : []), ...(fallback.length ? [{ divider: true }, ...fallback] : [])],
    };
  }
  if (!failure || Number(failure.status) === 409) {
    return {
      ...base,
      repo:       '',
      statusText: 'Agents cannot start',
      tone:       'error',
      line:       ['No skills repository'],
      note:       SKILLS_ROW_COPY.none,
      face:       { id: 'change', label: 'Choose a skills repository' },
      caret:      [],
    };
  }

  return {
    ...base,
    repo:       '',
    statusText: 'Agents cannot start',
    tone:       'error',
    line:       [],
    note:       skillsRowReason(failure),
    face:       { id: 'change', label: 'Change the skills repository' },
    caret:      [{ id: 'check', label: 'Check now' }],
  };
}

/** The change sheet's result line after a check: the count, or the reason with "Nothing was saved." */
export function skillsRowSaved(answer) {
  const count = Array.isArray(answer?.skills) ? answer.skills.length : 0;

  return `${ count } skill${ count === 1 ? '' : 's' } in ${ answer?.repo || 'the repository' }. Saved.`;
}

export function skillsRowRefused(failure, repo) {
  return `${ skillsRowReason(failure, repo) } Nothing was saved.`;
}

// ── My Work (the fresh-install test, B3): the same row where a new person sees it, while agents cannot start ──────

/**
 * Whether My Work's setup card shows the Skills row: only while no agent could start (`skillsRowOf`'s error tone, "Agents
 * cannot start"). A saved copy in use, or a read still to come, shows nothing there; Settings shows every state.
 */
export function skillsRowOnMyWork(row) {
  return !!row && row.tone === 'error';
}

/** How often My Work reads the skills again while GitHub's token has not reached Workbench's services, and for how long. */
export const SKILLS_NOTICE_RETRY_MS = 10_000;
export const SKILLS_NOTICE_WAIT_MS = 3 * 60_000;

/**
 * Whether a failed read only says that Workbench's services have not seen the GitHub token yet. My Work reads the skills
 * once GitHub is connected, so there this is the moment after Connect GitHub (2026-12-01b, N1), not a problem to show.
 */
export function skillsRowAwaitingToken(failure) {
  return !!failure && skillsFault(failure) === 'token';
}

/**
 * What My Work's skills notice does with a read, `{ shown, retry }`. `kept`: the person used the row this visit, so it
 * stays to say how that went. `since`: when the wait began (the page opened, GitHub was saved, Refresh was pressed). A
 * read that is only waiting on the token shows nothing and is read again, until SKILLS_NOTICE_WAIT_MS has passed.
 */
export function skillsNoticeAfter(state, { kept = false, since = 0, now = Date.now() } = {}) {
  if (skillsRowAwaitingToken(state?.failure) && now - since < SKILLS_NOTICE_WAIT_MS) {
    return { shown: kept, retry: true };
  }

  return { shown: kept || skillsRowOnMyWork(skillsRowOf(state || {})), retry: false };
}

/**
 * The Skills page in place of its list while there is none to draw: `{ state, title, description, actions }`, as
 * UiEmptyState has them, the likeliest action first (the designer's R17 and Q12). `reading` while it is read again after
 * a press. Before GitHub is connected, or with no repository set, it is nobody's error. Reading a repository that is
 * missing or empty again answers the same, so somebody who may choose another (`canEdit`) is offered that.
 */
export function skillsPageUnread(failure, { reading = false, canEdit = false } = {}) {
  const what = 'Skills are what your agents know how to do.';
  const choose = canEdit ? [{ id: 'choose', label: 'Choose a skills repository' }] : [];
  const fault = skillsFault(failure || {});

  if (reading) {
    return { state: 'running', title: 'Reading your skills…', description: '', actions: [] };
  }
  if (fault === 'token') {
    return { state: '', title: 'Connect GitHub to see your skills', description: what, actions: [{ id: 'connect', label: 'Connect GitHub' }] };
  }
  if (fault === 'none') {
    return { state: '', title: 'This Rancher has no skills yet', description: what, actions: choose };
  }

  return {
    state:       'error',
    title:       'Your skills could not be read.',
    description: `${ skillsRowReason(failure) }${ fault && !canEdit ? ' An administrator can choose another one.' : '' }`,
    actions:     [...(fault ? choose : []), { id: 'again', label: 'Try again' }],
  };
}

/**
 * The states `?skills-preview=<id>` draws, for captures: none (`none`), a repository GitHub would not show (`unreadable`),
 * and one the person's token cannot read, so their agents use the built-in skills (`built-in`).
 */
export const SKILLS_ROW_PREVIEWS = ['none', 'unreadable', 'built-in'];

/** What a preview reads as, `{ answer, failure }` as SkillsRow holds them, or null for none. Never written anywhere. */
export function skillsRowPreview(search = '') {
  const id = new URLSearchParams(String(search || '')).get('skills-preview') || '';

  if (id === 'none') {
    return { answer: null, failure: { status: 409, message: 'No skills repository is set: skillsRepo is not set.' } };
  }
  if (id === 'unreadable') {
    return { answer: null, failure: { status: 502, message: 'GitHub could not resolve octocat/skills@main: Not Found' } };
  }
  if (id === 'built-in') {
    return { answer: { repo: 'octocat/skills', source: 'built-in', default: 'octocat/skills', skills: [{ name: 'my-issue-fix' }, { name: 'my-pr-review' }] }, failure: null };
  }

  return null;
}
