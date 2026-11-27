// Which integration ask (dev-api's GET /secrets/asks) this tab should prompt for now, if any. The person's rule
// (2026-11-27, "Prompt wherever I am"): an ask opens its prompt on whatever Dev page is on screen, once, in one tab they
// can see; never again after they answered it in any tab, after a refresh, or after they put that integration off with
// "Later", and not when it is connected. Every ask is also an inbox item (inbox.ts). Dev has one person for now, and
// they are an administrator, so an ask is theirs whoever's workspace it came from, the drawer's included. Pure, for node
// tests; DevShell reads the asks and remembers what was answered (answered.ts).

/** An ask's id: the same ask on every tab and after a refresh. */
export function askId(ask) {
  return `${ ask?.service || '' }:${ ask?.owner || '' }:${ ask?.at || '' }`;
}

/**
 * The newest ask to prompt for, or null. `ctx`: `visible` the tab can be seen; `answered(key)` whether `ask:<id>`
 * was answered; `steps` the setup steps, whose `later` and `done` an ask respects.
 */
export function askToPrompt(asks, ctx) {
  const c = ctx || {};

  if (!c.visible) {
    return null;
  }
  const step = (id) => (c.steps || []).find((s) => s.id === id);
  const mine = (asks || []).filter((a) => {
    const s = step(a?.service);

    return a?.service && !(c.answered && c.answered(`ask:${ askId(a) }`)) && !s?.later && s?.state !== 'done';
  });

  return mine.length ? mine[mine.length - 1] : null;
}
