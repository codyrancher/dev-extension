// Whose each row of dev-api's `/conversations` is. Beside the person's own it lists, to read, those of the people they
// share a workspace with. An id is its person's alone: the first conversation of two people in one workspace has the
// same, so a page that took both for the person's own drew the other's state on its tab.
//
// Pure, so `node --test` loads it: tests/conversation-person.test.mjs.

/** Whether the row is another person's. One of their own that ended with their access is only to read too, and theirs. */
export function conversationTheirs(row) {
  return row?.readOnly === true && !row.endedByShare;
}

/** The document as a page holds it: the person's own rows as `conversations`, the others' as `others`. */
export function conversationsByPerson(answer) {
  const others = answer.conversations.filter(conversationTheirs);

  return others.length ? { ...answer, conversations: answer.conversations.filter((c) => !conversationTheirs(c)), others } : answer;
}

/**
 * Everybody's rows, for what a workspace as a whole is doing. A question to somebody else waits on them and not on whoever
 * looks, so to this person that agent is only there.
 */
export function conversationsOfAll(answer) {
  return [...(answer?.conversations || []), ...(answer?.others || []).map((c) => (c.state === 'input' ? { ...c, state: 'idle' } : c))];
}
