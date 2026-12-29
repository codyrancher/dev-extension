/*
 * Claude Code asks about a command that may remove too much even in a chat that skips permissions, and mostly because it
 * could not read the command for certain. claude can write that one again so that it can be read, so it goes back to
 * claude in words and nobody is asked. Nothing is allowed here: Claude Code checks what claude sends next as well. Both
 * roads go by this, the structured chat's adapter and the terminal's hook (chat-hook.mjs).
 */

/** The check's own words for a command it could not read. One it read and found dangerous (`/usr`, a home) is the person's. */
const UNREAD = new RegExp([
  'Dangerous \\w+ operation on (?:possibly-empty variable path|statically-unresolvable target)',
  'Dangerous \\w+ operation on .*: Claude Code can\'t follow the directory changes',
  'Dangerous \\w+ operation (?:in a shell -c script|detected: the target is the output of a command substitution)',
  'This shell -c script runs rm and could not be checked',
  'This command passes a shell -c script that runs rm, and Claude Code could not check',
  'This command could not be checked for dangerous rm operations',
  'Claude Code can\'t be sure it read this command',
].map((words) => `^${ words }`).join('|'), 's');

/** Whether a permission's reason is that check's, about a command it could not read. A joined command's comes as `subcommandResults`. */
export function unreadRemoval(type, reason) {
  return ['safetyCheck', 'subcommandResults'].includes(type) && UNREAD.test(String(reason || ''));
}

/** How many of one agent's go back in a turn: the next is the person's. */
const TRIES = 2;

/**
 * What was sent back once this one is too, or null when it is the person's: the agent has had its tries this turn, or
 * sends the same command again. `kept` is what this returned last.
 */
export function sendBack(kept, { turn, agent = '', command }) {
  const before = kept?.turn === turn ? kept.sent : [];
  const own = before.filter((one) => one.agent === agent);

  return own.length < TRIES && !own.some((one) => one.command === command) ? { turn, sent: [...before, { agent, command }] } : null;
}

/** What claude is told of a command sent back. It forbids another route, so that the check stays what decides. */
export function sentBackWords(reason = 'Claude Code\'s check for dangerous removals could not read it for certain.') {
  return `Workbench sent this command back without running it, and nobody was asked: ${ reason }\n`
    + 'Send it again in a form this check can read. Name what is removed by its full path, or guard every variable in it: rm -f "${DIR:?}"/*. '
    + 'Put the removal in a command of its own, without cd before it. Make file edits with the Edit or Write tool, or in a command that removes nothing. '
    + 'Do not remove it by another route (find -delete, a script, another language). If it cannot be written this way, say what you want to remove and why, and stop.';
}
