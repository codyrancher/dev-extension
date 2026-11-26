// What conversations have cost, as the page reads it out of dev-api's `/conversations` document.
//
// Each row's `cost` is agents-api's figure (agent-conversations.mjs, conversationCost): the status
// line's running total for the session, or what its transcript last recorded, in US dollars; null
// when neither has said. Plain module so node tests load what the chat and the rail run.

/** What one conversation's session has cost so far in US dollars, as a document says, or null. */
export function conversationCostIn(answer, id) {
  const found = (answer?.conversations || []).find((c) => c?.id === id);
  const usd = typeof found?.cost === 'number' ? found.cost : NaN;

  return Number.isFinite(usd) && usd >= 0 ? usd : null;
}

/**
 * What some conversations have cost together, as a document says: the sum of the ones it has a
 * figure for, and how many that was, so a total missing some can say so rather than read as whole.
 */
export function conversationsCostIn(answer, ids) {
  let usd = 0;
  let known = 0;

  for (const id of ids) {
    const one = conversationCostIn(answer, id);

    if (one !== null) {
      usd += one;
      known++;
    }
  }

  return { usd, known };
}

/**
 * What one workspace's conversations have cost together, as a document says: every conversation the
 * document lists for that workspace, summed as conversationsCostIn does. The sidebar's card says it
 * (2026-11-26), where the workspace page's "For review" row used to.
 */
export function workspaceCostIn(answer, workspace) {
  const ids = (answer?.conversations || []).filter((c) => c?.workspace === workspace).map((c) => c.id);

  return conversationsCostIn(answer, ids);
}

/**
 * What a chat says its session has cost: the larger of the document's figure and the one its own
 * transcript last recorded (`cost-state`), or null when neither is above nothing.
 *
 * The larger because both are the same session's and a session's cost only grows: the transcript's
 * is as of the CLI's last flush, and the document's is missing until agents-api has heard one.
 */
export function chatCost(listed, recorded) {
  const known = [listed, recorded].map(Number).filter((usd) => Number.isFinite(usd) && usd > 0);

  return known.length ? Math.max(...known) : null;
}
