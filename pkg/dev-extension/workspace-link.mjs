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
 *   ?open=review                  The change
 *   ?open=browser | share         the browser, a share
 *   ?open=section:<id>            one of the column's sections, once the column has it (`findings`,
 *                                 `your-threads`, `since-review`, ...: workspace-rail.ts's ids)
 *   ?open=conversation            the conversation window; `focus` is a conversation's id, `asking` for
 *                                 the one waiting on an answer, or `stopped` for the last one that stopped
 */

/** The views the rail opens over the page by name. */
export const LINK_MODALS = ['pr', 'review', 'browser', 'share'];

/** How long a link waits for what it names (a section, a conversation) to arrive before it settles. */
export const LINK_WAIT_MS = 15000;

/** What an address asks to open, or null for nothing (every address from before these links). */
export function linkOf(query) {
  const open = String(query?.open || '');
  const focus = String(query?.focus || '').slice(0, 200);

  if (LINK_MODALS.includes(open)) {
    return { modal: open, prFocus: open === 'pr' ? focus : '' };
  }
  const section = /^section:([a-z0-9-]{1,60})$/.exec(open);

  if (section) {
    return { section: section[1] };
  }
  if (open === 'conversation') {
    return { conversation: focus || 'newest' };
  }

  return null;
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
