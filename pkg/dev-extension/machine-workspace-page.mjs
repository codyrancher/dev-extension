// What a machine workspace's page says and offers (designs/machines/screens-s1.md, sections 8 to 10), kept apart from
// pages/MachineWorkspace.vue so it is tested without mounting one: the page's split button for its machine's state, its
// empty state, the box at a terminal tab's bottom right, its chats and the line over a chat. The machine's own words are
// machine-words.mjs's, so the footer, the card and this page say a state the same way.
import { machinePrompt, machineSignedOutWords, machineNewKeyUnread } from './machine-words.mjs';
import { conversationMachine } from './conversation-id.mjs';

/**
 * The page's one split button: its face, whether the face is a fix (drawn primary), and the caret's rows. Every face
 * that is a fix opens the machine's sheet where that fix is, except Check again, which runs here. A changed host key
 * whose new key has not been read (machineNewKeyUnread) has nothing to compare yet, so it is Check again, as on the
 * machine's card and sheet; so are a chat's notice and a terminal's box below.
 */
export function machinePageActions(machine) {
  const name = machine?.name || 'the machine';
  const open = { id: 'open', label: `Open ${ name }` };
  const check = { id: 'check', label: 'Check again' };
  const divider = { divider: true };
  const remove = { id: 'remove', label: 'Remove the workspace…', danger: true };
  const fix = (face) => ({ face, fix: true, caret: [check, open, divider, remove] });
  const checkHere = { face: check, fix: true, caret: [open, divider, remove] };

  switch (machine?.state) {
  case 'key-refused':
    return fix({ id: 'key', label: 'Add the key line' });
  case 'password-refused':
    return machinePrompt(machine) ? { face: open, fix: false, caret: [check, divider, remove] } : fix({ id: 'password', label: 'Enter the new password' });
  case 'host-key-changed':
    return machineNewKeyUnread(machine) ? checkHere : fix({ id: 'compare', label: 'Compare the keys' });
  case 'unreachable':
    return checkHere;
  case 'connecting':
    return { face: open, fix: false, caret: [divider, remove] };
  default:
    return { face: open, fix: false, caret: [check, divider, remove] };
  }
}

/**
 * A phone's one bar (R16): New conversation with `newFace` of + New's rows (`choices`), or the fix when the machine
 * needs one, and everything else in its caret, + New's rows first.
 */
export function machinePhoneBar(machine, choices, newFace) {
  const { face, fix, caret } = machinePageActions(machine);

  return {
    face: fix ? face : { id: newFace, label: 'New conversation' },
    menu: [...choices.filter((row) => fix || row.id !== newFace), { divider: true }, ...(fix ? [] : [face]), ...caret],
  };
}

/** The body with no tab open. */
export function machinePageEmpty(machine, folderShown) {
  return {
    title: 'Nothing open yet',
    text:  `Start a conversation or a terminal in ${ folderShown } on ${ machine?.name || 'the machine' }.`,
  };
}

/**
 * The workspace's chats in dev-api's conversations document (`answer`), oldest first: each `m-<name>` row as a tab
 * reads it. `names` is the agent pod's list (conversations.ts, machineConversationNames), which alone has titles; null
 * while it has not answered. `agent` is what its CLI is doing, for the tab's dot: '' when the document has no state.
 * `made` are the chats made on this page, in this shape, drawn after the document's until it carries them; `over` is
 * the generation (machineChatGeneration) of the document's row for its id when it was made, if it had one.
 *
 * An ended chat stays in the document as `gone` for six hours, and has no title in the pod's list: it draws no tab,
 * as every other reader of the document skips it, and one made here goes with it rather than coming back from `made`.
 * But an id is handed out again once `end` frees it, so a chat made under one whose ended row is still there is not
 * that row's chat: it stays until the document carries a generation of its own (0.3.10040, where + New lost the new
 * tab and the strip fell back to its first).
 */
export function machineWorkspaceChats(answer, name, names = null, made = []) {
  const all = (Array.isArray(answer?.conversations) ? answer.conversations : []).filter((c) => name && conversationMachine(String(c?.id || '')) === name);
  const rows = all.filter((c) => c.state !== 'gone');
  const byId = new Map(all.map((c) => [String(c.id), c]));
  const carries = (c) => {
    const row = byId.get(String(c.id));

    return !!row && !(row.state === 'gone' && c.over && machineChatGeneration(row) === c.over);
  };
  const born = (c) => Date.parse(c.born || c.bornAt || '') || 0;

  return [...rows.sort((a, b) => born(a) - born(b)).map((c) => {
    const named = names?.get(String(c.id));

    return {
      id:      String(c.id),
      title:   named?.title || '',
      cli:     c.cli || named?.cli || '',
      // Workbench's own agent working there, or the machine's CLI.
      ours:    c.machineAgent === 'workbench',
      agent:   ['working', 'input', 'idle', 'finished'].includes(c.state) ? c.state : '',
      alive:   Boolean(c.alive),
      resting: Boolean(c.resting),
      born:    born(c),
    };
  }), ...(made || []).filter((c) => !carries(c))];
}

/** Which conversation a document row is, of those that have held its id: dev-api's `bornAt` moves with each one. */
export function machineChatGeneration(row) {
  return String(row?.bornAt || row?.born || '');
}

/**
 * Whether a chat's tab has no name of its own yet: none, or only its ordinal, which is what the pod's list gives a chat
 * agents-api has not named from a first prompt.
 */
export function machineChatUnnamed(chat) {
  const title = String(chat?.title || '');

  return !title || title === (/-(\d+)$/.exec(String(chat?.id || '')) || [])[1];
}

/**
 * The strip's tabs, terminals and chats together, in the order they were opened, so a new one of either kind is the
 * last: `{ key, kind, title }` with the record itself as `terminal` or `chat`. One whose time is not known yet (a chat
 * the document has not carried) goes last.
 */
export function machineTabs(terminals = [], chats = []) {
  const last = Number.MAX_SAFE_INTEGER;

  return [
    ...terminals.map((t) => ({
      key: t.tab, kind: 'terminal', title: t.title, at: Date.parse(t.made || '') || last, terminal: t,
    })),
    ...chats.map((c) => ({
      key: c.id, kind: 'chat', title: c.title || 'Conversation', at: c.born || last, chat: c,
    })),
  ].sort((a, b) => a.at - b.at);
}

/**
 * The line over a chat while its machine is not signed in (designs/machines/p1-plan.md, C2): `{ text, tone, spinner,
 * button, action }`, or null while it is. A chat's CLI keeps running on the machine through a drop, and a message sent
 * meanwhile waits for it (spec C8), so the line says that as well as the state; a sign-in the person has to mend has
 * the machine card's fix as its button, which the page opens (`action` is machinePageActions' id).
 *
 * Signed in, it is the chat's `cli` not signed in on the machine (C3: agents-api's `signedOut`, from the last turn
 * there), with a terminal on the machine as its button (`terminal`), where the fix is; a sign-in line says first.
 *
 * `ours`: Workbench's own agent, which runs here with the person's sign-in: it answers, and its work there waits.
 */
export function machineChatNotice(machine, cli = 'claude', ours = false) {
  const name = machine?.name || 'the machine';
  const what = ours ? 'Claude\'s work there' : 'Anything you send';
  const waits = `${ what } waits until it signs in again.`;

  switch (machine?.state) {
  case 'new':
    return {
      text: `${ name } is not set up.`, tone: 'attention', button: 'Finish adding', action: 'open',
    };
  case 'connecting':
    return { text: `Connecting to ${ name }…`, tone: 'waiting', spinner: true };
  case 'unreachable':
    return { text: `${ name } is not answering. ${ what } waits until it answers.`, tone: 'attention' };
  case 'key-refused':
    return {
      text: `${ name } refused the key. ${ waits }`, tone: 'error', button: 'Add the key line', action: 'key',
    };
  case 'password-refused':
    return machinePrompt(machine)
      ? {
        text: `${ name } asks for more than a password. ${ waits }`, tone: 'error', button: 'Check again', action: 'check',
      }
      : {
        text: `${ name } refused the password. ${ waits }`, tone: 'error', button: 'Enter the new password', action: 'password',
      };
  case 'host-key-changed':
    return {
      text: `${ name }'s host key changed. ${ waits }`, tone: 'error', ...keyChangedButton(machine),
    };
  default: {
    const words = !ours && Array.isArray(machine?.signedOut) && machine.signedOut.includes(cli) ? machineSignedOutWords(machine, cli) : null;

    return words && { ...words, tone: 'attention', action: 'terminal' };
  }
  }
}

/** A changed host key's button in a chat's notice and a terminal's box: the page's face for it, so all three agree. */
function keyChangedButton(machine) {
  const { face } = machinePageActions(machine);

  return { button: face.label, action: face.id };
}

/** The exit code a Status carries (terminal-socket.mjs, terminalStatus), or null. */
function exitCodeOf(status) {
  const cause = (status?.details?.causes || []).find((c) => c?.reason === 'ExitCode');

  return cause ? Number(cause.message) : null;
}

/**
 * The box at a terminal tab's bottom right (section 10): `{ text, tone, spinner, button, action }`, or null for none.
 *
 * `report` is PodTerminal's: its `state`, the last `status` the socket sent, whether it is `retrying`, whether a spell
 * of asking again `gaveUp`, and whether it has `drawn` output, which makes a wait a reconnect rather than a first
 * connect. A refusal opens the socket to send the Status that says why, so open with a Status is not a terminal.
 * `tmux` is the machine's (false when its check did not find it) and `typed` whether a key has been typed since it
 * opened. `action` is what the button does: `reconnect` in the terminal, the rest on the page.
 *
 * How agents-api ends or refuses one (designs/machines/handoffs/A.md, A2): a 503 that says to wait while a connection
 * is opened, while the machine is unreachable, or when a connection with tmux drops, which PodTerminal asks again for
 * two minutes; a final 409 for a machine whose sign-in or host key needs the person; and exit 255 for a shell that
 * ended with a dropped connection, which only happens with no tmux to keep it.
 */
export function machineTerminalBox({
  machine = null, report = null, tmux = null, typed = false,
} = {}) {
  const name = machine?.name || 'the machine';
  const {
    state = 'connecting', status = null, retrying = false, gaveUp = false, drawn = false,
  } = report || {};

  if (state === 'open' && !status) {
    return tmux === false && !typed ? { text: `${ machine?.os === 'windows' ? 'This' : `No tmux on ${ name }: this` } terminal ends if the connection drops.`, tone: 'muted' } : null;
  }
  if (Number(status?.code) === 409) {
    switch (machine?.state) {
    case 'key-refused':
      return {
        text: `${ name } refused the key.`, tone: 'error', button: 'Add the key line', action: 'key',
      };
    case 'password-refused':
      return machinePrompt(machine)
        ? {
          text: `${ name } asks for more than a password.`, tone: 'error', button: 'Check again', action: 'check',
        }
        : {
          text: `${ name } refused the password.`, tone: 'error', button: 'Enter the new password', action: 'password',
        };
    case 'host-key-changed':
      return {
        text: `${ name }'s host key changed.`, tone: 'error', ...keyChangedButton(machine),
      };
    default:
      // The machine as the page last read it does not say why yet: the words agents-api sent, until it is read again.
      return {
        text: status?.message || `${ name } refused this terminal.`, tone: 'error', button: `Open ${ name }`, action: 'open',
      };
    }
  }
  if (gaveUp) {
    return {
      text: `Lost the connection to ${ name }.`, tone: 'attention', button: 'Reconnect', action: 'reconnect',
    };
  }
  // A Status that says to wait is asked again once its socket closes: waiting already, not an error for a moment.
  const waiting = retrying || Boolean(status?.details?.retryAfterSeconds);

  if (waiting && machine?.state === 'unreachable') {
    return {
      text: `No answer from ${ name }.`, tone: 'attention', button: 'Reconnect', action: 'reconnect',
    };
  }
  if (waiting || (state !== 'closed' && !status)) {
    return { text: drawn ? `Reconnecting to ${ name }…` : `Connecting to ${ name }…`, tone: 'waiting', spinner: true };
  }
  const exit = exitCodeOf(status);

  if (exit === 255) {
    return {
      text: 'This terminal ended when the connection dropped.', tone: 'muted', button: 'Open a new shell', action: 'reconnect',
    };
  }
  if (status?.status === 'Success' || exit !== null) {
    return {
      text: 'The shell exited.', tone: 'muted', button: 'Open a new shell', action: 'reconnect',
    };
  }
  if (status?.message) {
    return {
      text: status.message, tone: 'error', button: 'Reconnect', action: 'reconnect',
    };
  }

  return {
    text: `Lost the connection to ${ name }.`, tone: 'attention', button: 'Reconnect', action: 'reconnect',
  };
}

/**
 * Closing a terminal tab (T5): the question when a program other than the shell runs in it, else null and it closes at
 * once. `running` is what the tab's record says runs in it, a program's name or true for one not named.
 */
export function machineTerminalCloseQuestion(terminal) {
  const running = terminal?.running;

  if (!running) {
    return null;
  }

  return {
    title:        `Close ${ terminal.title }?`,
    message:      `${ typeof running === 'string' ? running : 'A program' } is still running in it. Closing the tab ends it.`,
    confirmLabel: 'Close',
    danger:       true,
  };
}
