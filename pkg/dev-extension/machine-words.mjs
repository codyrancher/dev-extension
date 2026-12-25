// A machine's state in words (designs/machines/screens-s1.md, section 1), once, for every place that says it: the
// footer's row and item, the machine's card and sheet, the Workspaces page's row and the machine workspace page. Two
// places that each spelled "Not answering" would drift, and a disc and its word must share one token. Pure, for node
// tests, and for the page.
//
// A machine is GET /me/machines's `{ id, name, host, port, user, signIn, publicKey?, pinned, state, detail, tools,
// workspaces }`. Its `detail` is what the state needs said (designs/machines/p1-plan.md, section 3): `why`
// (`timeout`, `name` or `refused`, agents-api's machine-ssh.mjs) when it is not answering, `prompt` when what asked was not a password prompt, and
// `offered`, the fingerprint it offers now, when its host key changed. Its `os` is `linux`, `macos`, `windows`, or '' when
// no check has said.

import { windowsPath } from './machine-paths.mjs';

export const MACHINE_STATES = ['new', 'connecting', 'connected', 'key-refused', 'password-refused', 'host-key-changed', 'unreachable'];

/** How long a sign-in prompt is quoted, as the machine sent it. */
export const MACHINE_PROMPT_MAX = 60;

const lower = (text) => text.charAt(0).toLowerCase() + text.slice(1);

/** What asked for more than a password, cut at MACHINE_PROMPT_MAX, or '' when the refusal was a password's. */
export function machinePrompt(machine) {
  const prompt = machine?.state === 'password-refused' ? String(machine.detail?.prompt || '').replace(/\s+/g, ' ').trim() : '';

  return prompt.length > MACHINE_PROMPT_MAX ? `${ prompt.slice(0, MACHINE_PROMPT_MAX - 1) }…` : prompt;
}

/** Why a machine is not answering, as a row's detail: `Timed out`, `Name not found`, `Connection refused`, or ''. */
const UNREACHABLE = { timeout: 'Timed out', name: 'Name not found', refused: 'Connection refused' };

/** The unreachable state in a sentence (`No answer from home.lan: timed out.`), naming the address, not the name. */
export function machineUnreachableSentence(machine) {
  const host = machine?.host || machine?.name || 'the machine';
  const reason = machine?.detail?.why;

  if (reason === 'name') {
    return `${ host } was not found.`;
  }
  if (reason === 'refused') {
    return `${ host } refused the connection on port ${ Number(machine?.port) || 22 }.`;
  }

  return reason === 'timeout' ? `No answer from ${ host }: timed out.` : `No answer from ${ host }.`;
}

/**
 * A machine's state as a status: the `level` the footer ranks it at (footer-status.mjs's FOOTER_LEVELS, or `unknown`),
 * the `tone` its disc and word share, its `glyph`, the row's `word` and `detail` (none when connected: its soft green
 * disc says it), and what the footer's item `says` of it alone.
 */
export function machineStatus(machine) {
  const name = machine?.name || '';
  const base = {
    level: 'up', tone: 'done', glyph: 'dot', word: '', detail: '', says: '',
  };

  switch (machine?.state) {
  case 'connected':
    return base;
  case 'new':
    return {
      ...base, level: 'low', tone: 'attention', word: 'Not set up', says: `${ name } is not set up`,
    };
  case 'connecting':
    return {
      ...base, level: 'working', tone: 'waiting', glyph: 'spinner', word: 'Connecting', says: `Connecting to ${ name }`,
    };
  case 'key-refused':
    return {
      ...base, level: 'problem', tone: 'error', word: 'Key refused', says: `${ name } refused the key`,
    };
  case 'password-refused': {
    const prompt = machinePrompt(machine);

    return prompt ? {
      ...base, level: 'problem', tone: 'error', word: 'Asks for more than a password', detail: `It asked "${ prompt }"`, says: `${ name } asks for more than a password`,
    } : {
      ...base, level: 'problem', tone: 'error', word: 'Password refused', says: `${ name } refused the password`,
    };
  }
  case 'host-key-changed':
    return {
      ...base, level: 'problem', tone: 'error', word: 'Host key changed', says: `${ name }'s host key changed`,
    };
  case 'unreachable':
    return {
      ...base, level: 'low', tone: 'attention', word: 'Not answering', detail: UNREACHABLE[machine.detail?.why] || '', says: `${ name } is not answering`,
    };
  default:
    // A state this page does not know (a newer dev-api's): said as nothing rather than guessed at.
    return { ...base, level: 'unknown', tone: 'muted' };
  }
}

/** A machine row's accessible name: `home, key refused`, `home, not answering, timed out`, `home` when connected. */
export function machineLabel(machine) {
  const { word, detail } = machineStatus(machine);

  return word ? `${ machine.name }, ${ lower(word) }${ detail ? `, ${ lower(detail) }` : '' }` : machine.name;
}

/** The card's state line, one or two sentences, and the token they are in; none when connected. */
export function machineStateLines(machine) {
  const { name } = machine;
  const { tone } = machineStatus(machine);
  // agents-api says `open` when a refusal came while masters it signed in before still serve their tabs; without it,
  // nothing open is being served, and saying it keeps working would not be true.
  const open = machine.detail?.open ? ['What is open keeps working.'] : [];

  switch (machine.state) {
  case 'new':
    return { tone, lines: ['Not set up yet.'] };
  case 'connecting':
    return { tone, lines: ['Connecting…'], spinner: true };
  case 'key-refused':
    return { tone, lines: [`${ name } refused the key.`, ...open] };
  case 'password-refused': {
    const prompt = machinePrompt(machine);

    return prompt
      ? { tone, lines: [`${ name } asked "${ prompt }", which is not a password.`, 'Workbench can sign in with a password or a key only.'] }
      : { tone, lines: [`${ name } refused the password.`, ...open] };
  }
  case 'host-key-changed':
    return { tone, lines: [`${ name }'s host key changed.`, machineNewKeyUnread(machine) ? 'Check again to read the key it offers now.' : 'Trust the new one only if you changed it yourself.'] };
  case 'unreachable':
    return { tone, lines: [machineUnreachableSentence(machine), 'Workbench keeps trying.'] };
  default:
    return { tone, lines: [] };
  }
}

/** Each CLI a machine chat runs: its name as the + New menu gives it, and how it is signed in on the machine. */
const SIGNED_OUT = { claude: ['Claude Code', 'run claude and sign in with /login'], agy: ['Antigravity', 'run agy and sign in'] };

/**
 * A machine chat's line when `cli` is not signed in on the machine (C3): `{ text, button }`, the sentence and the label
 * of the chat's way to a terminal there, or null for a CLI it does not know. A turn sent again once it is signed in goes
 * through, so it does not say the chat waits.
 */
export function machineSignedOutWords(machine, cli) {
  const { name } = machine;
  const how = Object.hasOwn(SIGNED_OUT, cli) ? SIGNED_OUT[cli] : null;

  return how ? { text: `${ how[0] } isn't signed in on ${ name }: in a terminal there, ${ how[1] }, then send again.`, button: 'Open a terminal' } : null;
}

/** Where it is: `<user>@<host>`, with `:<port>` only when the port is not 22. */
export function machineWhere(machine) {
  const port = Number(machine?.port) || 22;

  return `${ machine.user }@${ machine.host }${ port === 22 ? '' : `:${ port }` }`;
}

/** A fingerprint cut in the middle (`SHA256:9fK2…Wq1c`), for a strip; the whole goes in its title. */
export function machineFingerprintShort(fingerprint) {
  const text = String(fingerprint || '');
  const [kind, hash = ''] = text.includes(':') ? [text.slice(0, text.indexOf(':')), text.slice(text.indexOf(':') + 1)] : ['', text];

  return hash.length > 10 ? `${ kind ? `${ kind }:` : '' }${ hash.slice(0, 4) }…${ hash.slice(-4) }` : text;
}

/**
 * A host key's type as the sheet says it (`ssh-ed25519` is `ED25519`, `ecdsa-sha2-nistp256` is `ECDSA`), and as its
 * file on the machine is named (`/etc/ssh/ssh_host_ed25519_key.pub`), for the command that checks it.
 */
export function machineKeyKind(type) {
  const kind = String(type || '').replace(/^ssh-/, '').replace(/-.*$/, '').toLowerCase();

  return { shown: kind.toUpperCase(), file: /^[a-z0-9]+$/.test(kind) ? kind : 'ed25519' };
}

/** The file on the machine its host key's public half is in, for the command that checks the fingerprint. */
export function machineHostKeyFile(kind, os = '') {
  return os === 'windows' ? `C:\\ProgramData\\ssh\\ssh_host_${ kind }_key.pub` : `/etc/ssh/ssh_host_${ kind }_key.pub`;
}

/** Where a key line for the machine's user goes: Windows' sshd reads an administrator's from a file of its own. */
export function machineKeyPlace(machine) {
  return machine?.os === 'windows'
    ? `C:\\ProgramData\\ssh\\administrators_authorized_keys, or to .ssh\\authorized_keys in their home if they are not an administrator there`
    : '~/.ssh/authorized_keys';
}

/** The comment that ends the authorized_keys line Workbench added (`workbench-<id>`), or ''. */
export function machineKeyComment(machine) {
  return String(machine?.publicKey || '').trim().split(/\s+/)[2] || '';
}

/**
 * A password machine that has a key line kept was given one by "Use a key instead", and refused it (dev-api keeps the
 * line either way, and moves the machine to the key only when the key alone was taken).
 */
export function machineRefusesKeys(machine) {
  return machine?.signIn === 'password' && !!machine.publicKey;
}

/** How it signs in, as the strip says it. */
export function machineSignInWords(machine) {
  if (machine?.signIn === 'key') {
    return 'a key';
  }

  return machineRefusesKeys(machine) ? `a password (${ machine.name } does not take keys)` : 'a password';
}

/**
 * A tool's version as the rows say it: the probe's output names the tool around it (`tmux 3.3a`, `2.1.353 (Claude
 * Code)`) beside a label that already does, so only the version is kept. Output with no version in it is shown whole.
 */
export function machineToolVersion(said) {
  const text = String(said || '');

  return /\d+(?:\.\d+)+[a-z]?/.exec(text)?.[0] || text;
}

/**
 * The tools it was found to have, as UiFacts rows: a version, `Not found`, or nothing before the first check. `found` is
 * the probe's word for one that is there and said no version: it does not run, like a claude with no node.
 */
export function machineToolRows(tools, { explainTmux = false, os = '' } = {}) {
  // None of them is used on Windows: a terminal is its own shell, and the agent there is Workbench's.
  if (os === 'windows') {
    return [];
  }
  const said = (value, missing = 'Not found') => (value === false ? missing : (value === 'found' ? 'Installed, but it does not run' : (typeof value === 'string' ? machineToolVersion(value) : '')));

  return [
    { k: 'tmux', v: said(tools?.tmux, explainTmux ? 'Not found: a terminal ends if the connection drops.' : 'Not found') },
    { k: 'Claude Code', v: said(tools?.claude) },
    { k: 'Antigravity', v: said(tools?.agy) },
  ].filter((row) => row.v);
}

/**
 * A folder in the user's home with `~` for the home (`~/home-server`), as the rows show it. The folder is as the machine
 * resolved it, which does not say where the home is, so the usual homes are taken for it: `/root` for root, else
 * `/home/<user>` or macOS's `/Users/<user>`. Any other folder is shown whole. A Windows machine's is shown as Windows
 * writes it: `~\site`, `D:\work`.
 */
export function machineFolderShown(folder, machine) {
  const text = String(folder || '');
  const user = String(machine?.user || '');

  if (machine?.os === 'windows') {
    // `corp\dev` and `dev@corp.example` have the home `dev`, whichever case it was typed in.
    const own = `/c/users/${ user.split('\\').pop().split('@')[0].toLowerCase() }`;
    const inHome = user && `${ text.toLowerCase() }/`.startsWith(`${ own }/`);

    return windowsPath(inHome ? `~${ text.slice(own.length) }` : text);
  }
  const homes = user === 'root' ? ['/root'] : [`/home/${ user }`, `/Users/${ user }`];
  const home = user && homes.find((h) => text === h || text.startsWith(`${ h }/`));

  return home ? `~${ text.slice(home.length) }` : text;
}

/**
 * The card's (and the sheet's) one split button for the state: its face, whether only the face is disabled and why,
 * and the caret's rows. `sheet` is the machine sheet, where a new password is typed: its face saves it. A changed host
 * key is trusted only from the sheet, where both fingerprints are whole: the card's face opens it.
 */
export function machineActions(machine, { sheet = false } = {}) {
  const { name } = machine;
  const remove = { id: 'remove', label: `Remove ${ name }…`, danger: true };
  const check = { id: 'check', label: 'Check again' };
  const openFolder = { id: 'open-folder', label: 'Create workspace' };

  switch (machine.state) {
  case 'new':
    // Pinned already (an add sheet closed at the sign-in): Check signs in as it stands, Finish adding gives the step.
    return { face: { id: 'finish', label: 'Finish adding' }, caret: machine.pinned ? [check, remove] : [remove] };
  case 'connecting':
    return {
      face: openFolder, faceDisabled: true, faceTitle: `Waits until ${ name } is connected`, caret: [remove],
    };
  case 'connected':
    return {
      face:  openFolder,
      caret: [
        check,
        machine.signIn === 'key' ? { id: 'copy-key', label: 'Copy the key line' } : { id: 'use-key', label: 'Use a key instead' },
        { id: 'divider', divider: true },
        remove,
      ],
    };
  case 'password-refused':
    if (machinePrompt(machine)) {
      return { face: check, caret: [remove] };
    }

    return sheet ? { face: { id: 'save', label: 'Check and save' }, caret: [check, remove] } : { face: { id: 'password', label: 'Enter the new password' }, caret: [check, remove] };
  case 'host-key-changed':
    // A new key not read yet has nothing to compare or trust: a check reads it, and Trust is not offered until then.
    if (machineNewKeyUnread(machine)) {
      return { face: check, caret: [remove] };
    }

    return { face: sheet ? { id: 'trust', label: 'Trust the new key…' } : { id: 'compare', label: 'Compare the keys' }, caret: [remove] };
  case 'key-refused':
  case 'unreachable':
    return { face: check, caret: [remove] };
  default:
    return { face: check, caret: [remove] };
  }
}

/** `a, b and c`; with more than three, the first three and `and {n} more`. */
function names(list) {
  const shown = list.length > 3 ? list.slice(0, 3) : list;
  const more = list.length - shown.length;

  if (more) {
    return `${ shown.join(', ') } and ${ more } more`;
  }

  return shown.length > 1 ? `${ shown.slice(0, -1).join(', ') } and ${ shown[shown.length - 1] }` : shown.join('');
}

/** What a Remove's dialog says when it failed: `name` is still there, and why (components/ask.ts, `failed`). */
export function machineNotRemovedSaid(name, error) {
  const why = error?.name === 'AbortError' ? 'it took too long to answer.'
    : error instanceof TypeError ? 'this Rancher could not be reached.'
      : String(error?.message || error);

  return `${ name } was not removed: ${ why }`;
}

/** The confirmation for removing a machine (M9): what goes, what stays, and the authorized_keys line left to the person. */
export function machineRemoveQuestion(machine) {
  const { name } = machine;
  const workspaces = (machine.workspaces || []).map((w) => w.name);
  const comment = machineKeyComment(machine);

  return {
    title:        `Remove ${ name }?`,
    message:      workspaces.length
      ? `Its workspaces go too: ${ names(workspaces) }. Their terminals and chats stop. The folders and files on ${ name } stay as they are.`
      : `Its terminals and chats stop. Nothing on ${ name } is deleted.`,
    note:         comment ? `Workbench does not edit authorized_keys. Remove the line that ends in ${ comment } from ${ machine.os === 'windows' ? 'it' : '~/.ssh/authorized_keys' } on ${ name } yourself.` : '',
    whole:        [name, comment, ...workspaces],
    confirmLabel: 'Remove',
    danger:       true,
  };
}

/**
 * What a removal says of the chats it could not end (M9, W6): dev-api's answer and the shell's notice after a retry say
 * it alike. The notice's Try again is what to do, so the sentence says only what happened.
 */
export function machineNotEndedSaid(count) {
  return count === 1 ? 'A chat could not be ended.' : `${ count } chats could not be ended.`;
}

/** The confirmation for removing one machine workspace (W6): its terminals stop, its machine and its folder stay. */
export function machineWorkspaceRemoveQuestion(workspace, machine) {
  return {
    title:        `Remove the workspace ${ workspace.name }?`,
    message:      `Its terminals and chats stop. ${ machine?.name ? `${ machine.name }, the folder` : 'The folder' } ${ machineFolderShown(workspace.folder, machine) } and its files stay as they are.`,
    whole:        [machine?.name],
    confirmLabel: 'Remove',
    danger:       true,
  };
}

/** `Now`, in the card and the sheet, while the new key has not been read. */
export const MACHINE_KEY_NOT_READ = 'Not read yet';

/**
 * Whether a machine's host key changed and the new one has not been read (it stopped answering before a check read
 * it): nothing can show it, so there is nothing to compare or trust yet.
 */
export function machineNewKeyUnread(machine) {
  return machine?.state === 'host-key-changed' && !machine.detail?.offered;
}

/** What a Trust says that arrives with no new key read, from a page that had not caught up: the sheet's error line. */
export function machineKeyUnreadSaid(machine) {
  return `${ machine.name }'s new key has not been read yet. Check again first.`;
}

/** The confirmation for trusting a changed host key. The sheet it is asked from shows both fingerprints whole. */
export function machineTrustQuestion(machine) {
  const { name } = machine;

  return {
    title:        `Trust ${ name }'s new host key?`,
    message:      `Trust it only if you changed ${ name }'s host key yourself, for example by reinstalling it. Otherwise another computer may be answering as ${ name }.`,
    whole:        [name],
    confirmLabel: 'Trust the new key',
    danger:       true,
  };
}

/** The confirmation for "Use a key instead". */
export function machineUseKeyQuestion(machine) {
  const { name, user } = machine;

  return {
    title:        `Sign in to ${ name } with a key?`,
    message:      `Workbench adds one line to ${ machine.os === 'windows' ? '' : '~/.ssh/' }authorized_keys for ${ user } on ${ name }, then tries the key. If ${ name } takes it, it signs in with the key from now on and no longer needs the password.`,
    whole:        [user, name],
    confirmLabel: 'Use a key',
  };
}

/** What "Use a key instead" came to, as the card's result line. */
export function machineUseKeyResult(machine, accepted) {
  const comment = machineKeyComment(machine);

  return accepted
    ? { tone: 'done', text: `${ machine.name } now signs in with a key.` }
    : { tone: 'attention', text: `${ machine.name } does not take keys, so it still signs in with the password.${ comment ? ` The line Workbench added ends in ${ comment }. You can remove it.` : '' }` };
}

/**
 * A machine workspace's State column on the Workspaces page: `Connected` in the default tone, `Connecting` muted, the
 * row word in its token otherwise, and `Removing` while it goes; the title is the detail as a sentence.
 */
export function machineWorkspaceState(machine, { removing = false } = {}) {
  if (removing) {
    return { word: 'Removing', tone: 'error', title: '' };
  }
  if (!machine) {
    return { word: 'Machine removed', tone: 'muted', title: '' };
  }
  const status = machineStatus(machine);
  const title = machineStateLines(machine).lines[0] || '';

  if (machine.state === 'connected') {
    return { word: 'Connected', tone: 'default', title: '' };
  }
  if (machine.state === 'connecting') {
    return { word: 'Connecting', tone: 'muted', title };
  }

  return { word: status.word || machine.state, tone: status.tone, title };
}
