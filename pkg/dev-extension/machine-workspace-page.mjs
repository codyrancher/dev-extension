// What a machine workspace's page says and offers (designs/machines/screens-s1.md, sections 8 to 10), kept apart from
// pages/MachineWorkspace.vue so it is tested without mounting one: the page's split button for its machine's state, its
// empty state, and the box at a terminal tab's bottom right. The machine's own words are machine-words.mjs's, so the
// footer, the card and this page say a state the same way.
import { machinePrompt } from './machine-words.mjs';

/**
 * The page's one split button: its face, whether the face is a fix (drawn primary), and the caret's rows. Every face
 * that is a fix opens the machine's sheet where that fix is, except Check again, which runs here.
 */
export function machinePageActions(machine) {
  const name = machine?.name || 'the machine';
  const open = { id: 'open', label: `Open ${ name }` };
  const check = { id: 'check', label: 'Check again' };
  const divider = { id: 'divider', divider: true };
  const remove = { id: 'remove', label: 'Remove the workspace…', danger: true };
  const fix = (face) => ({ face, fix: true, caret: [check, open, divider, remove] });

  switch (machine?.state) {
  case 'key-refused':
    return fix({ id: 'key', label: 'Add the key line' });
  case 'password-refused':
    return machinePrompt(machine) ? { face: open, fix: false, caret: [check, divider, remove] } : fix({ id: 'password', label: 'Enter the new password' });
  case 'host-key-changed':
    return fix({ id: 'compare', label: 'Compare the keys' });
  case 'unreachable':
    return { face: check, fix: true, caret: [open, divider, remove] };
  case 'connecting':
    return { face: open, fix: false, caret: [divider, remove] };
  default:
    return { face: open, fix: false, caret: [check, divider, remove] };
  }
}

/** The body with no tab open. */
export function machinePageEmpty(machine, folderShown) {
  return {
    title: 'Nothing open yet',
    text:  `Open a terminal on ${ machine?.name || 'the machine' }, in ${ folderShown }, from New.`,
  };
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
    return tmux === false && !typed ? { text: `No tmux on ${ name }: this terminal ends if the connection drops.`, tone: 'muted' } : null;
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
        text: `${ name }'s host key changed.`, tone: 'error', button: 'Compare the keys', action: 'compare',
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
