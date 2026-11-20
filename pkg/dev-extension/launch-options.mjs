/**
 * What a conversation's CLI starts with: which CLI, its model, its effort and its mode (2026-11-20).
 *
 * The CLI was a choice at creation and nothing else was: every pane started on whatever the CLI's own
 * settings said, so a code review and a quick question ran on the same model at the same effort, and a
 * skill starting a conversation for a job had no say. Now each conversation is made with all four -
 * what its creator asked for, else Settings' defaults for that CLI (dev-api's `agent-defaults` doc) -
 * kept beside it as `<sessions>/<id>.launch` (sessions.sh `launch`), and shell.sh passes them as the
 * CLI's own flags every time the pane starts: claude `--model --effort --permission-mode`, agy
 * `--model --effort --mode`. The chat's picker changes the running session, as either CLI's own
 * command does; a restart is back on what the conversation was made with.
 */

export const LAUNCH_CLIS = ['claude', 'agy'];
export const LAUNCH_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
/** Each CLI's modes as its launch flag takes them: claude's --permission-mode, agy's --mode. */
export const LAUNCH_MODES = {
  claude: ['acceptEdits', 'auto', 'bypassPermissions', 'manual', 'dontAsk', 'plan'],
  agy:    ['auto', 'accept-edits', 'plan'],
};
/** An alias, a full name or an id: `opus`, `opus[1m]`, `claude-opus-5-5`, `gemini-4-neon-medium`. */
const LAUNCH_MODEL = /^[A-Za-z0-9][\w.:[\]-]{0,79}$/;
const LAUNCH_FIELDS = ['model', 'effort', 'mode'];

/** One CLI's options, every field checked: what is not one it takes is '' (the CLI's own default). */
export function launchOptionsOf(cli, input) {
  const i = input && typeof input === 'object' ? input : {};
  const modes = LAUNCH_MODES[cli] || [];

  return {
    model:  typeof i.model === 'string' && LAUNCH_MODEL.test(i.model) ? i.model : '',
    effort: LAUNCH_EFFORTS.includes(i.effort) ? i.effort : '',
    mode:   modes.includes(i.mode) ? i.mode : '',
  };
}

/** Why an asked-for value cannot be used, or ''. Unset ('' or absent) is always fine: it is the default. */
export function launchProblem(cli, input) {
  const i = input && typeof input === 'object' ? input : {};

  if (i.cli !== undefined && i.cli !== '' && !LAUNCH_CLIS.includes(i.cli)) {
    return `"cli" is one of ${ LAUNCH_CLIS.join(', ') }.`;
  }
  const ok = launchOptionsOf(cli, i);

  for (const key of LAUNCH_FIELDS) {
    if (i[key] !== undefined && i[key] !== '' && ok[key] !== i[key]) {
      return key === 'model' ? '"model" is an alias, a full name or an id: letters, digits and . _ : [ ] -, 80 at most.'
        : key === 'effort' ? `"effort" is one of ${ LAUNCH_EFFORTS.join(', ') }.`
          : `"mode" for ${ cli } is one of ${ LAUNCH_MODES[cli].join(', ') }.`;
    }
  }

  return '';
}

/** The stored defaults, every field checked: `{ cli, claude: {model, effort, mode}, agy: {...} }`. */
export function launchDefaultsOf(stored) {
  const s = stored && typeof stored === 'object' ? stored : {};

  return {
    cli:    LAUNCH_CLIS.includes(s.cli) ? s.cli : '',
    claude: launchOptionsOf('claude', s.claude),
    agy:    launchOptionsOf('agy', s.agy),
  };
}

/**
 * What a new conversation starts with: each field the creator asked for, else the default for its CLI.
 * An asked-for '' is "the CLI's own default", not "Settings' default": a script can opt out of a field.
 */
export function launchFor(defaults, ask = {}) {
  const d = launchDefaultsOf(defaults);
  const cli = LAUNCH_CLIS.includes(ask.cli) ? ask.cli : (d.cli || 'claude');
  const asked = launchOptionsOf(cli, ask);
  const out = { cli };

  for (const key of LAUNCH_FIELDS) {
    out[key] = typeof ask[key] === 'string' ? asked[key] : d[cli][key];
  }

  return out;
}

/** The launch as `sessions.sh launch` takes it on stdin, and shell.sh reads it back: four lines. */
export function launchText(launch) {
  return `${ [launch.cli, launch.model, launch.effort, launch.mode].join('\n') }\n`;
}

/**
 * `agy models` as families, in its order: `{ name, id, ids: { <effort>: <id> }, efforts }`. A name's
 * parenthesis is its effort only when it names one, so `Orchestrator (Neon)` stays a model of its own.
 */
export function agyFamilies(text) {
  const families = [];

  for (const line of String(text || '').split('\n')) {
    const m = /^([a-z0-9][\w.-]{1,80})\t(.+?)\s*$/.exec(line);

    if (!m) {
      continue;
    }
    const level = /^(.*?) \((low|medium|high|xhigh|max)\)$/i.exec(m[2]);
    const name = level ? level[1] : m[2];
    let family = families.find((f) => f.name === name);

    if (!family) {
      family = { name, id: m[1], ids: {} };
      families.push(family);
    }
    if (level) {
      family.ids[level[2].toLowerCase()] = m[1];
    }
  }

  return families.map((f) => ({ ...f, efforts: LAUNCH_EFFORTS.filter((e) => f.ids[e]) }));
}

/** The id agy takes for a family at an effort: that effort where it has it, else medium, else its only id. */
export function agyFamilyId(family, effort) {
  return family?.ids?.[effort] || family?.ids?.medium || family?.id || '';
}

/**
 * The models a CLI offers, from what it prints, `[{ value, label, efforts }]` in the CLI's own order:
 * claude's `--help` (the aliases its `--model` line names, quoted; any effort), or `agy models` - one per
 * family, its id the family's medium (agy-session.sh puts the chosen effort into it) with the efforts it has.
 */
export function launchModels(cli, text) {
  const body = String(text || '');

  if (cli === 'agy') {
    return agyFamilies(body).map((f) => ({ value: agyFamilyId(f, 'medium'), label: f.name, efforts: f.efforts }));
  }
  const at = body.indexOf('--model');
  const section = at < 0 ? '' : body.slice(at, at + 600).split(/\n\s{0,4}--/)[0].split(/full name/)[0];

  return [...new Set([...section.matchAll(/'([A-Za-z0-9][\w.-]*)'/g)].map((m) => m[1]))].map((value) => ({ value, label: value, efforts: LAUNCH_EFFORTS }));
}
