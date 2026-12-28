// What My Work's widgets say about themselves (onboarding P4, design section 2): the one sentence an empty widget
// shows on day one (R10), and the shorter description its title carries as hover text and accessible description
// once it has content (R11). One module, so a node test can hold every sentence to the rules: muted, no "Settings",
// no failure words. Next up's is the one three-sentence exception the PM approved, with "Nothing is waiting on you
// right now." last.
import { identityTitle } from './workspace-identity.mjs';

export const FIRST_RUN_EMPTY = {
  'next-up':    'Next up ranks what needs you: reviews asked of you, your pull requests with failing checks or new comments, issues assigned to you, and agents waiting on your answer. A card\'s button takes you to what needs you, or starts your agent on it. Nothing is waiting on you right now.',
  review:       'Pull requests that ask for your review, or are assigned to you, appear here.',
  mine:         'Pull requests you opened appear here with their checks. A fix made in Workbench lands here as a draft.',
  'issue-list': 'Issues assigned to you on GitHub appear here.',
  workspaces:   'A workspace is one checkout with its own agent. Workbench makes one when you start a fix or a review.',
};

export const FIRST_RUN_DESCRIPTIONS = {
  'next-up':    'Everything you are working on and reviewing, with a workspace or without, what waits on you first.',
  review:       FIRST_RUN_EMPTY.review,
  mine:         'Pull requests you opened appear here with their checks.',
  'issue-list': FIRST_RUN_EMPTY['issue-list'],
  workspaces:   'A workspace is one checkout with its own agent.',
};

/** The key a widget's words are kept under: a pull request list by its source, every other widget by its type. */
function firstRunKey(widget) {
  if (widget?.type === 'pr-list') {
    return widget.config?.source === 'mine' ? 'mine' : 'review';
  }

  return String(widget?.type || '');
}

/** The sentence an empty widget shows, or '' for a widget that keeps its own. */
export function emptySentence(widget) {
  return FIRST_RUN_EMPTY[firstRunKey(widget)] || '';
}

/** The description a widget's title carries, or '' for none. */
export function widgetDescription(widget) {
  return FIRST_RUN_DESCRIPTIONS[firstRunKey(widget)] || '';
}

/** What an empty widget offers in place, or '' for nothing: Paste a pull request link, or Browse. */
export function emptyAction(widget) {
  return { review: 'paste-pr', 'issue-list': 'browse' }[firstRunKey(widget)] || '';
}

/**
 * A workspace as a person names it (R24): by its item, "Fix #12 · <issue title>" or "Review #14 · <pull request
 * title>", never by its object name, which stays secondary text on its own page. Other workspaces are called what every
 * page calls them.
 */
export function workspaceItemName(workspace) {
  const w = workspace || {};
  const kind = w.identity?.kind || '';
  const n = Number(kind === 'fix' ? w.identity?.issue : (kind === 'review' ? w.identity?.pr : 0)) || 0;
  const title = String(w.title || '').trim();

  if (n && (kind === 'fix' || kind === 'review')) {
    return `${ kind === 'fix' ? 'Fix' : 'Review' } #${ n }${ title ? ` · ${ title }` : '' }`;
  }

  return identityTitle({ name: String(w.name || ''), title });
}

/**
 * What Customize puts in the agent's box (R14), built from the widgets on the page, so every prompt names something
 * the person can see: the face moves one list above the first, and the caret's two change a list's rows and hide the
 * last widget. `widgets` are the layout's, drawn, with their titles.
 */
export function customizePrompts(widgets = []) {
  const named = (widgets || []).filter((w) => w && w.type !== 'setup' && w.title);
  const first = named[0];
  const mover = named.find((w) => w.type === 'pr-list' && w.config?.source === 'mine' && w !== first) || named[1];
  const list = named.find((w) => ['pr-list', 'issue-list'].includes(w.type) && w !== mover) || named.find((w) => ['pr-list', 'issue-list'].includes(w.type));
  const last = named[named.length - 1];
  const out = [];

  out.push(first && mover ? `On My Work, move ${ mover.title } above ${ first.title }` : 'On My Work, put back the default widgets');
  if (list) {
    out.push(`On My Work, show 10 rows in ${ list.title }`);
  }
  if (last && last !== first && last !== mover) {
    out.push(`On My Work, hide ${ last.title }`);
  }

  return out;
}

export const FIRST_RUN_CUSTOMIZE = {
  heading: 'Customize My Work',
  text:    'Change the order, the size, which lists are shown and which columns they have by asking your agent. The layout is yours. Until you change it, you get this Rancher\'s default.',
  face:    'Ask the agent',
};

/**
 * The issue list's line for followed issues the person's GitHub token cannot read (multi-user phase 2, design 2.8), from
 * the queue's `unreadable` count: '' for none. Not an error and nothing to press: the issue is someone else's to share.
 */
export function followedUnreadableLine(count) {
  const n = Math.floor(Number(count)) || 0;

  return n > 0 ? `${ n } followed issue${ n === 1 ? '' : 's' } can't be read with your GitHub token.` : '';
}

/** `?issues-preview=unreadable-<n>` draws the issue list's line for n followed issues, for captures; null for none. */
export function followedUnreadablePreview(search = '') {
  const found = /^unreadable-(\d{1,3})$/.exec(new URLSearchParams(String(search || '')).get('issues-preview') || '');

  return found ? Number(found[1]) : null;
}
