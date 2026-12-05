/**
 * Links into the views of a workspace's page (2026-11-27), so a button elsewhere (My Work's rows) lands
 * the person in the dialog the work is in rather than on the page around it. Pure, for
 * tests/workspace-link.test.mjs; WorkspaceRail reads it on arrival and takes it off the address, so a
 * reload falls back to the view the rail keeps for itself.
 *
 *   ?open=pr                      the pull request view; `focus` is where in it:
 *          &focus=t:<thread>        a thread (any key of the view's index: `t:`, `r:`, `l:`, `u:`)
 *          &focus=your-review       the review being written, with its drafted replies
 *          &focus=filter:unresolved the index filtered to what still needs an answer (or `filter:pending`)
 *          &focus=tab:checks        the Checks tab, on its first failing check (or `tab:commits`, `tab:files`)
 *          &focus=merge | ready | reviewers | description   the merge box, Ready for review, the
 *                                 reviewers strip, the description (nextup-workspace-modal.md §3)
 *          &focus=first:draft | first:finding | first:needs-you | post   the first drafted reply, the first
 *                                 finding, the first thread waiting on the person, the face's Post
 *          &focus=check:<name>      that check's failure on the Checks tab
 *          &tab=<tab>               a tab, when there is no `focus` (`findings` and `replies`, the tabs the
 *                                 Conversation tab's walk took in on 2026-12-05, land on its first to go)
 *   ?tab=findings | replies | conversation | overview | commits | checks | files   the same, `open=pr` implied
 *   ?open=review                  The change
 *   ?open=browser | share         the browser, a share
 *   ?open=reviewers               the pull request view on its reviewers strip (the Add reviewers dialog it
 *                                 was is gone: pr-modal design §4.4)
 *   ?open=section:<id>            one of the column's sections, once the column has it (`findings`,
 *                                 `your-threads`, `since-review`, ...: workspace-rail.ts's ids), its sheet open;
 *                                 `focus` is where in it (sectionFocus): `first-to-go`, `finding:<id>`,
 *                                 `discussion:<key>` (a finding's or a thread's discussion, open and switched
 *                                 to), `post` (the sheet's Post), `first-unsent`, `first-unresolved`, `first-new`
 *                                 (the first thread with a reply since the person's review). A section
 *                                 this stage does not have opens the pull request view instead (sectionFallback)
 *   ?open=conversation            the conversation window; `focus` is a conversation's id, `asking` for
 *                                 the one waiting on an answer, or `stopped` for the last one that stopped.
 *                                 A discussion's conversation goes to its finding or thread instead.
 *
 * The page reads these from its address and the workspace modal hands the same `{ open, focus }` to
 * WorkspaceDetail as its `link`: one path for both.
 */

/** The views the rail opens over the page by name. */
export const LINK_MODALS = ['pr', 'review', 'browser', 'share'];

/** How long a link waits for what it names (a section, a conversation) to arrive before it settles. */
export const LINK_WAIT_MS = 15000;

/** The pull request view's tabs a `tab` query can name, the two it no longer has included (pr-view.mjs tabName). */
const PR_VIEW_TABS = ['findings', 'replies', 'overview', 'conversation', 'commits', 'checks', 'files'];

/** What an address asks to open, or null for nothing (every address from before these links). */
export function linkOf(query) {
  const open = String(query?.open || '');
  const tab = PR_VIEW_TABS.includes(String(query?.tab || '')) ? String(query.tab) : '';
  const focus = String(query?.focus || '').slice(0, 200) || (tab && (!open || open === 'pr') ? `tab:${ tab }` : '');

  if (LINK_MODALS.includes(open)) {
    return { modal: open, prFocus: open === 'pr' ? focus : '' };
  }
  if (!open && tab) {
    return { modal: 'pr', prFocus: focus };
  }
  if (open === 'reviewers') {
    return { modal: 'pr', prFocus: 'reviewers' };
  }
  const section = /^section:([a-z0-9-]{1,60})$/.exec(open);

  if (section) {
    return { section: section[1], focus: sectionFocus(focus) ? focus : '' };
  }
  if (open === 'conversation') {
    return { conversation: focus || 'newest' };
  }

  return null;
}

/**
 * Where in a section a link goes (`?open=section:<id>&focus=`), or null for nothing it knows: `{ kind, id }`
 * with `kind` one of first-to-go, finding, discussion, post, first-unsent, first-unresolved, first-new.
 */
export function sectionFocus(focus) {
  const text = String(focus || '');

  if (['first-to-go', 'post', 'first-unsent', 'first-unresolved', 'first-new'].includes(text)) {
    return { kind: text, id: '' };
  }
  const one = /^(finding|discussion):([a-z]{0,2}\d{1,12})$/.exec(text);

  return one ? { kind: one[1], id: one[2] } : null;
}

/** The column's sections whose threads are the pull request view's drafts and conversation entries. */
const THREAD_SECTIONS = ['since-push', 'earlier-rounds', 'your-threads', 'reviewers'];

/** The column's sections whose items are the pull request view's findings. */
const FINDING_SECTIONS = ['findings', 'findings-so-far'];

/** What a section link that falls back to the pull request view says, politely. */
export const SECTION_FALLBACK_SAID = 'That section isn\'t at this stage; showing it in the pull request.';

/**
 * Where in the pull request view a section link lands when its section is not in the column at this stage
 * (pr-modal design §10.1): a drafted reply, a thread waiting on the person, a finding, the face's Post, a
 * discussion or the commits since the review, as WorkspacePr's `focus`; '' for the view's own landing.
 * The sections are the ones those links name since Feedback and the findings stages draw them, and the
 * view holds the same things at every stage.
 */
export function sectionFallback(section, focus) {
  const id = String(section || '');
  const want = sectionFocus(focus);

  if (id === 'since-review') {
    return 'commits:since-review';
  }
  if (!want) {
    return '';
  }
  if (want.kind === 'discussion') {
    return `discussion:${ want.id }`;
  }
  if (THREAD_SECTIONS.includes(id)) {
    return ({ 'first-unsent': 'first:draft', 'first-unresolved': 'first:needs-you', 'first-new': 'first:needs-you' })[want.kind] || '';
  }
  if (FINDING_SECTIONS.includes(id)) {
    if (want.kind === 'finding') {
      return `l:${ want.id }`;
    }

    return ({ 'first-to-go': 'first:finding', post: 'post' })[want.kind] || '';
  }

  return '';
}

/**
 * The finding or thread a discussion's conversation is about, from its title (`Discuss comment #12`, as
 * CommentDiscussion names one): the key the column keeps its discussions by, `12`, `gh<id>` for a reply or a
 * thread on GitHub and `rd<id>` for a draft. '' for any other conversation.
 */
export function discussionKey(title) {
  const discussed = /^Discuss (comment|reply|draft|thread) #(\d+)/.exec(String(title || ''));

  return discussed ? `${ ({ reply: 'gh', draft: 'rd', thread: 'gh' })[discussed[1]] || '' }${ discussed[2] }` : '';
}

/** The query a link to a view is: `{ open, focus }` without empties, for a route's `query`. */
export function linkQuery(view) {
  if (!view?.open) {
    return {};
  }

  return view.focus ? { open: view.open, focus: view.focus } : { open: view.open };
}

/**
 * The conversation a link means, of `conversations` (`{ id, agent }`, newest last): the one named, the
 * newest one asking (`agent` is `input`), the newest that stopped, or the newest. '' while the one named
 * is not there yet; once `late`, the newest rather than nothing.
 */
export function linkedConversation(conversations, want, late = false) {
  const list = Array.isArray(conversations) ? conversations : [];

  if (!list.length) {
    return '';
  }
  const newest = list[list.length - 1].id;
  const latest = (test) => [...list].reverse().find(test)?.id || '';

  if (want === 'asking') {
    return latest((c) => c.agent === 'input') || (late ? newest : '');
  }
  if (want === 'stopped') {
    return latest((c) => ['idle', 'finished', 'input'].includes(c.agent)) || newest;
  }
  if (want && want !== 'newest') {
    return list.some((c) => c.id === want) ? want : (late ? newest : '');
  }

  return newest;
}
