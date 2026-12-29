// What dev-api asks of the room there is: each guarded start of server.mjs weighed here, and each thing let out of the
// line started again the way its route starts it (the rules in ../capacity.mjs, the line and the governor in capacity.mjs).
//
// server.mjs hands over its own functions, so that the wiring in it is one statement and a line at each start.
//
// Inlined into server.mjs by scripts/gen-dev-api.mjs, so every top-level name starts with `capacity` or `CAPACITY_`.
import { capacityToolName } from '../capacity.mjs';
import { conversationLocation, conversationMachine, conversationProject } from '../conversation-id.mjs';
import { identityQuoted } from '../workspace-identity.mjs';
import { accessPeopleOwnerDisplayNames } from './access-people.mjs';
import { capacityRecorderFor } from './capacity-recorder.mjs';
import { capacityFor, capacityReaderFor, capacityStoreFor } from './capacity.mjs';
import { LIVE_SLOT_KIND } from './live-slot.mjs';
import { personScopeActive } from './person-scope.mjs';
import { projectMembersCallerRole } from './project-members.mjs';
import {
  USER_TOOL_LABEL_ANNOTATION, USER_TOOL_OWNER_LABEL, userToolIsKind, userToolIsPersonalNamespace,
} from './user-tools.mjs';
import {
  STEP_NOTES, addConversation, setupFailed, setupNoted, setupSummary,
} from './workspace-setup.mjs';

/** The setup steps that clone and install: what takes a turn, two at a time. */
export const CAPACITY_SETUP_STEPS = ['bundle', 'namespace', 'pod', 'prepare'];
/** A workspace asked for a moment ago may not be in the informer's copy yet, so only an entry this old can be called gone. */
const CAPACITY_GONE_MS = 60_000;
const CAPACITY_OWNER_LABEL = 'dev.rancher.io/owner';
/** How long a request waits for a conversation somebody else is starting: a patient start may take minutes. */
export const CAPACITY_ALONE_MS = 25_000;

/**
 * @param api server.mjs's own: its clients (`k8s`, `kube`, `fetch`, `saToken`, `readFile`), who is asking (`people`,
 *   `routeGuard`, `personOf`, `callerRequest`, …), and what starts and stops each kind of thing.
 */
export function capacityServiceFor(api) {
  const {
    LABEL_CLUSTER, LABEL_TOOL, LABEL_TOOL_OF, LABEL_WORKSPACE, PREVIEW_APP, TOOL_KINDS, AUTO_SKIPPED, NAMESPACE, failure, k8s, kube, people, wsSetup, now = Date.now,
  } = api;
  const log = (line) => console.log(`[dev-api] room: ${ line }`);
  const ownerIn = (instance) => String(instance?.metadata?.labels?.[CAPACITY_OWNER_LABEL] || '');

  /** On this cluster: a workspace on another one uses none of this one's room, so it is never weighed. */
  function local(instance) {
    return !!instance && (instance.metadata?.labels?.[LABEL_CLUSTER] || 'local') === 'local';
  }

  /** Every local workspace's and tool's namespace, from the informer's copies: what counts as Workbench's own. */
  function places() {
    const owners = new Map();
    const out = [];

    for (const instance of kube.list('instances') || []) {
      const workspace = instance.metadata?.labels?.[LABEL_WORKSPACE];

      if (workspace && instance.spec?.app !== PREVIEW_APP && local(instance)) {
        owners.set(workspace, ownerIn(instance));
        out.push({
          namespace: `dev-${ workspace }`, workspace, tool: '', own: false, label: '', owner: owners.get(workspace), since: '',
        });
      }
    }
    for (const ns of kube.list('toolNamespaces') || []) {
      const labels = ns.metadata?.labels || {};
      const tool = String(labels[LABEL_TOOL] || '');

      if (tool && !ns.metadata.deletionTimestamp) {
        const workspace = userToolIsPersonalNamespace(ns) ? '' : String(labels[LABEL_TOOL_OF] || '');

        out.push({
          namespace: ns.metadata.name,
          workspace,
          tool,
          own:       userToolIsKind(tool),
          label:     String(ns.metadata.annotations?.[USER_TOOL_LABEL_ANNOTATION] || ''),
          owner:     owners.get(workspace) || String(labels[USER_TOOL_OWNER_LABEL] || ''),
          since:     String(ns.metadata.creationTimestamp || ''),
        });
      }
    }

    return out;
  }

  /** Whom an answer is for: the caller of the request being handled, else the person a loop runs for. */
  async function who(req = api.callerRequest.getStore()) {
    const [caller, person, users, records] = await Promise.all([
      req ? api.routeGuard.caller(req).catch(() => null) : null,
      req ? api.personOf(req).catch(() => null) : api.personActing().catch(() => null),
      api.meUsers.get().catch(() => []),
      people.people().catch(() => []),
    ]);
    const shown = accessPeopleOwnerDisplayNames({ users, records: records || [] });

    return {
      by:        String(person?.owner || ''),
      names:     new Set([person?.owner, ...(caller?.names || [])].filter(Boolean)),
      admin:     caller?.admin === true,
      many:      (records || []).filter(personScopeActive).length > 1,
      ownerName: (owner) => String(shown.get(owner) || ''),
      role:      (workspace) => (caller ? projectMembersCallerRole({
        caller, workspace: kube.get('instances', workspace) || { name: workspace }, memberships: api.projectMembersState.current,
      }) : 'none'),
    };
  }

  /** Who asked, for the entry: a page, an agent's command, or an automation. */
  async function from(req = api.callerRequest.getStore()) {
    const caller = req ? await api.routeGuard.caller(req).catch(() => null) : null;

    return !req ? 'automation' : (['workspace', 'agent', 'service'].includes(caller?.class) ? 'agent' : 'page');
  }

  /**
   * Whether what is asked comes from inside the cluster - a chat, an automation, a hook - and not from somebody at a page.
   * One nobody can place is taken for a page's, since a person's message never waits.
   */
  const inside = async(req) => (await from(req).catch(() => 'page')) !== 'page';

  /** An owner as the caller of their own tool's start, when it begins from the line with nobody asking. */
  async function callerOf(owner) {
    const person = await people.byOwner(owner);

    if (!person?.userId) {
      throw failure(409, 'Whoever asked for it is not a person of this Rancher any more.');
    }

    return {
      admin: await api.userIsAdmin(person.userId) === true, userId: person.userId, owner, name: String(person.displayName || person.name || owner),
    };
  }

  // -- Setups

  /** A setup that waited begins only now: what a page times it from, since `requestedAt` is its gen and stays. */
  const setupBegun = (record) => {
    record.begunAt = new Date(now()).toISOString();
  };

  /** A setup let go on: from the line, or because it has no entry there any more. */
  function setupGo(record, turn) {
    delete record.inLine;
    delete record.takenOut;
    setupBegun(record);
    record.turn = record.turn || turn;
    setupNoted(record, STEP_NOTES[record.step] || record.note);
    api.wsSetupSave(record);
    api.workspaceMoved(record.name);
    api.wsSetupKick(record.name);
  }

  /** A held setup's note is its place in the line. */
  function setupPlaced(record) {
    const line = record.inLine ? core.lineOf(record.name) : null;

    return !!line && setupNoted(record, core.setupNote(line));
  }

  /**
   * A setup asks for room before it goes on: held, with its place as its note, or let go. Answers its `line`, or null.
   * One that waits already, or was taken out, asks again as what it was.
   */
  async function setup(record, as, { owner = '', room = '', conversation = null } = {}) {
    const already = record.inLine ? core.lineOf(record.name) : null;
    const waited = !!(record.inLine || record.takenOut);
    const kind = already?.kind || record.takenOut || as;
    const line = await core.admit({
      kind, workspace: record.name, conversation: already?.conversation || conversation?.id || '', what: conversation?.title || record.title || record.name, owner, from: await from(), room,
    }, await who());

    if (record.takenOut) {
      delete record.takenOut;
      api.registrarSoon();
    }
    if (line) {
      record.inLine = line.id;
      setupNoted(record, core.setupNote(line));
    } else {
      delete record.inLine;
      if (waited) {
        setupBegun(record);
      }
      record.turn = record.turn || kind === 'workspace';
    }

    return line;
  }

  /** A setup as `to` is told of it, with its place in the line. */
  function setupAnswer(record, to) {
    const line = record?.inLine ? core.lineOf(record.name, to) : null;

    return line ? { ...setupSummary(record), line } : setupSummary(record);
  }

  // -- One at a time

  const alones = new Map();

  /**
   * One start of a conversation at a time, whoever makes it: the line, a setup or a request. A message is queued only
   * while nobody is starting its conversation, or it would land in a queue that was just emptied. With `waitMs`, a 503
   * when it is not `fn`'s turn by then, and `fn` never runs.
   */
  function alone(id, fn, waitMs = 0) {
    let begun = false;
    let late = false;
    const run = (alones.get(id) || Promise.resolve()).then(() => {
      begun = true;

      return late ? undefined : fn();
    });
    const tail = run.catch(() => {});

    alones.set(id, tail);
    tail.then(() => {
      if (alones.get(id) === tail) {
        alones.delete(id);
      }
    });
    if (!waitMs) {
      return run;
    }

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!begun) {
          late = true;
          reject(failure(503, 'It is being started. Ask again in a moment.'));
        }
      }, waitMs);

      run.then(resolve, reject).finally(() => clearTimeout(timer));
    });
  }

  // -- The line's own work

  /** Start an entry of the line now, as its owner. */
  async function begin(entry) {
    api.wsSetupLoad();
    const record = wsSetup.records.get(entry.workspace);

    if (entry.kind === 'workspace' || (record?.inLine && record.inLine === entry.id)) {
      if (record?.inLine) {
        setupGo(record, entry.kind === 'workspace');
      }

      return;
    }
    await api.personAs(entry.owner, async() => {
      if (entry.kind === 'start') {
        await api.wsStartAsked(entry.workspace, true);
      } else if (entry.kind === 'agent') {
        // A message to a chat that has run starts its agent, and never its workspace, whoever sent it.
        if (!entry.wake) {
          await api.conversationPrepare(entry.workspace);
        }
        await alone(entry.conversation, () => api.conversationStartNow(entry.conversation, entry.body?.values?.cli || '', { kept: !!entry.wake }));
      } else if (entry.kind === 'run') {
        await api.autoRunFromLine(entry.automation, entry.run);
      } else if (!entry.workspace) {
        await api.startPersonalTool(entry.tool, null, await callerOf(entry.owner));
      } else {
        await api.startTool(entry.workspace, entry.tool, entry.body || {}, null, userToolIsKind(entry.tool) ? await callerOf(entry.owner) : null);
      }
    });
  }

  /** An entry taken out: its setup or its run says so. What was made stays, and Retry or a new start puts it back. */
  async function dropped(entry) {
    const record = wsSetup.records.get(entry.workspace);

    // By its kind too, since an entry made again after the line was lost has another id than its setup remembers.
    if (record?.inLine && (record.inLine === entry.id || entry.kind === 'workspace')) {
      delete record.inLine;
      record.takenOut = entry.kind;
      setupFailed(record, new Error('Taken out of line.'), now(), { final: true });
      api.wsSetupSave(record);
      api.workspaceMoved(record.name);
      // Its row says so, and nothing of the cluster's moves to have the list built again.
      api.registrarSoon();
    }
    if (entry.kind === 'run') {
      await api.personAs(entry.owner, async() => api.updateAutoRun(entry.automation, entry.run, {
        state: AUTO_SKIPPED, inLine: '', note: 'Taken out of line.', endedAt: new Date(now()).toISOString(),
      }));
    }
  }

  /** Every place in the line may have moved with one entry: each held setup's note says its own. */
  function moved(entry) {
    if (entry) {
      for (const record of wsSetup.records.values()) {
        if (setupPlaced(record)) {
          api.wsSetupSave(record);
        }
      }
      api.hubPublish((p) => ['/workspaces', '/conversations'].includes(p.split('?')[0]) || p.startsWith('/tools/') || p.startsWith('/automations/'));
    }
    api.hubPublish((p) => p === '/capacity');
  }

  const core = capacityFor({
    k8s,
    reader: capacityReaderFor({
      k8s, fetch: api.fetch, token: api.saToken, readFile: api.readFile, podPath: api.podName ? `/api/v1/namespaces/${ NAMESPACE }/pods/${ api.podName }` : '', now, log,
    }),
    store:    capacityStoreFor({ k8s, namespace: NAMESPACE }),
    settings: () => api.devSettings()?.capacity,
    holder:   () => api.auto.holder,
    places,
    titles:   (workspace) => ({
      title: String(api.registrar().find((w) => w.name === workspace)?.title || wsSetup.records.get(workspace)?.title || ''), about: String(api.wsStatus.statuses?.[workspace]?.title || ''),
    }),
    agents: (workspace) => api.conversations().filter((row) => row?.workspace === workspace && row.alive && !row.resting && ['working', 'input'].includes(row.state))
      .map((row) => ({ state: row.state === 'input' ? 'asked' : 'working', since: String(row.changedAt || '') })),
    setups: () => [...wsSetup.records.values()].filter((r) => r.state === 'working').map((r) => {
      const underway = !r.inLine && CAPACITY_SETUP_STEPS.includes(r.step);

      // Between two tries of a step it gives its turn away, and is still not set up.
      return {
        name: r.name, title: r.title || '', inLine: r.inLine || '', underway, settingUp: underway && !!r.turn && !(r.retryAt > now()), owner: api.workspaceOwnerOf(r.name),
      };
    }).concat([...wsSetup.records.values()].filter((r) => r.state === 'failed').map((r) => ({ name: r.name, failed: true }))),
    begin:      Object.fromEntries(['workspace', 'start', 'tool', 'agent', 'run'].map((kind) => [kind, begin])),
    dropped,
    gone:       (entry) => (entry.wake && api.conversations().some((row) => row?.id === entry.conversation && row.state === 'gone')) || (!!entry.workspace && (api.wsDeletingNames().has(entry.workspace) || (kube.get('instances', entry.workspace) === null && now() - entry.at > CAPACITY_GONE_MS))),
    // The list has a chat whose agent ended by itself as alive too, which nobody woke: so its pane is asked as well, and
    // one that cannot be asked waits on.
    up:         async(entry) => api.conversations().some((row) => row?.id === entry.conversation && row.alive && !row.resting) && !await api.paneAsleep(entry.conversation).catch(() => true),
    deployment: (namespace) => k8s(`/apis/apps/v1/namespaces/${ namespace }/deployments/${ namespace }`).catch(() => null),
    moved,
    now,
    newId:      api.newId,
    log,
  });

  // -- The guarded starts

  /**
   * A stopped workspace asked to start: null when it may now, else what the route answers. One that runs already, one on
   * another cluster and a Restart (it ran a moment ago) are not weighed.
   */
  async function start(name, body, instance) {
    const row = (await api.registrarAnswer()).workspaces.find((w) => w.name === name);

    if (body?.manual === true || !local(instance) || row?.replicas > 0) {
      return null;
    }
    const to = await who();
    const already = core.lineOf(name, to);

    if (body?.room === 'open' && !already) {
      const held = core.held(name, to);

      if (held) {
        return { name, running: false, held };
      }
    }
    // It waits as something more than a start, being made or for its agent: that is what goes on, or says its place.
    const more = already && already.kind !== 'start';
    const line = more && body?.room !== 'now' ? already : await core.admit({
      kind: already?.kind || 'start', workspace: name, conversation: already?.conversation || '', what: String(row?.title || name), owner: ownerIn(instance), from: await from(), room: body?.room, front: body?.front === true,
    }, to);
    const record = wsSetup.records.get(name);

    if (!line && more && record?.inLine) {
      setupGo(record, already.kind === 'workspace');
    }

    return line ? { name, running: false, line } : null;
  }

  /** What a tool in line is answered as: on its way, so that an older page and the `tools` command say where it is. */
  function toolAnswer(line) {
    return {
      kind: line.tool, workspace: line.workspace, running: true, ready: false, waiting: true, expires: '', minutes: 0, detail: line.text, line,
    };
  }

  /** A tool with no namespace that waits for one, or null. */
  async function toolWaits(workspace, kind) {
    const key = ['tool', workspace, kind, '', ''].join(':');

    return core.waiting(key) ? toolAnswer(core.waiting(key, await who())) : null;
  }

  /** A tool asked for: null when it may start now, else the tool as it waits. One that runs is only renewed. `named`: the label of a person's own. */
  async function tool(workspace, kind, body, namespace, named = '') {
    // `null` is the copy saying it is not there; when it cannot say, a tool that runs must not be put in line.
    if (kind === 'browser' || kind === 'rancher-master' || kind === LIVE_SLOT_KIND || !(TOOL_KINDS.includes(kind) || userToolIsKind(kind)) || kube.get('toolNamespaces', namespace) !== null) {
      return null;
    }
    const instance = workspace ? await api.installationNamed(workspace) : null;

    if (workspace && !local(instance)) {
      return null;
    }
    const label = `${ named || capacityToolName(kind) }${ workspace ? ` for ${ workspace }` : '' }`;
    const to = await who();
    const line = await core.admit({
      kind: 'tool', workspace, tool: kind, namespace: workspace ? '' : namespace, what: label.charAt(0).toUpperCase() + label.slice(1), owner: ownerIn(instance) || [...to.names][0] || '', from: await from(), body, room: body?.room,
    }, to);

    if (line) {
      api.toolsMoved(workspace || 'me');
    }

    return line ? toolAnswer(line) : null;
  }

  /**
   * The first turn of a new agent in a workspace: null when it may start now, else the entry it waits as.
   * `queued` is all that waits in its queue, for a setup to see taken.
   */
  async function agent(id, {
    workspace, title = '', cli = '', room = '', queued = '',
  }) {
    const instance = workspace ? await api.installationNamed(workspace) : null;

    if (!local(instance)) {
      return null;
    }
    const record = wsSetup.records.get(workspace);

    // Its workspace is not made yet: the setup starts this one with its own, so there is one entry for both.
    if (record?.inLine) {
      const known = (record.conversations || []).find((c) => c.id === id);

      if (!known || queued) {
        addConversation(record, { id, title: known?.title || title, delivery: queued ? 'queued' : 'none', queued }, { cli: known?.cli || cli });
        setupPlaced(record);
        api.wsSetupSave(record);
      }

      return core.lineOf(workspace, await who());
    }

    return core.admit({
      kind: 'agent', workspace, conversation: id, what: title || workspace, owner: String((await api.personActing())?.owner || ownerIn(instance)), from: await from(), body: cli ? { values: { cli } } : {}, room,
    }, await who());
  }

  // -- A chat that rests and is sent a message

  /** What a conversation waits as, by itself or with the setup that starts it, or null. */
  function waitsAs(id, to) {
    const workspace = conversationProject(id);
    const record = wsSetup.records.get(workspace);
    const own = core.waiting(['agent', workspace, '', id, ''].join(':'), to);

    return own || (record?.inLine && (record.conversations || []).some((c) => c.id === id) ? core.lineOf(workspace, to) : null);
  }

  /**
   * A message from inside the cluster to a chat whose agent rests, or a start of one: null when its agent may start now,
   * else the entry it waits as (spec.md, G2). Seventeen chats were sent a word each in 95 seconds on 28 December, and
   * their agents took more than twice the processor there was.
   *
   * `keep(line)` keeps the message where the start finds it. A chat that waits already is not weighed again: its start is
   * the line's, and what is sent meanwhile goes behind what is kept. Runs within `alone`.
   */
  async function wake(id, { cli = '', keep = async() => {} } = {}) {
    let already = null;
    let line = null;

    try {
      const to = await who();

      already = waitsAs(id, to);
      line = already || await wakeAsked(id, cli, to);
    } catch (e) {
      log(`${ id } could not be weighed, so it starts: ${ e?.message || e }`);
    }
    if (line) {
      try {
        await keep(line);
      } catch (e) {
        // Its sender is told that it was not kept, so there is nothing to start its agent for.
        if (!already) {
          await core.leave((entry) => entry.id === line.id);
        }
        throw e;
      }
    }

    return line;
  }

  async function wakeAsked(id, cli, to) {
    const workspace = conversationProject(id);
    const instance = workspace ? await api.installationNamed(workspace) : null;

    // On a computer of the person's own, or for a workspace on another cluster: it takes none of this Rancher's room.
    if (conversationMachine(id) || (workspace && !local(instance))) {
      return null;
    }
    const title = api.conversations().find((row) => row?.id === id)?.tabTitle;

    return core.admit({
      kind: 'agent', wake: true, workspace, conversation: id, what: String(title || workspace || id), owner: String((await api.personActing())?.owner || ownerIn(instance)), from: await from(), body: cli ? { values: { cli } } : {},
    }, to);
  }

  /** The name a message that waits with `line` is kept under: the same words, sent again while it waits, are kept once. */
  const keptAs = (line, text) => `wake-${ line.id }-${ api.hash(text).slice(0, 32) }`;

  let begun = 0;

  /** Chats whose agents came to life, by the list: each is counted, whichever way it was started. */
  async function woke(ids) {
    const here = ids.filter((id) => !conversationMachine(id) && (!conversationProject(id) || local(kube.get('instances', conversationProject(id)))));

    begun += here.length;
    if (here.length) {
      await core.woke(here.map((id) => ({ conversation: id, workspace: conversationProject(id), run: conversationLocation(id).startsWith('auto-') })));
    }
  }

  // -- The machine's log

  const { record } = capacityRecorderFor({
    dir: api.recordDir, fs: api.files, readFile: api.readFile, by: String(api.podName || '').slice(-5), now, log,
    sample: () => {
      const since = begun;

      begun = 0;

      return {
        ...core.vitals(), list: api.listRead(), agents: api.conversations(), begun: since,
      };
    },
  });

  /** The conversations that wait and that `to` may see, by id, each with the entry it waits as: its own, or its workspace's. */
  function conversationLines(to) {
    const out = new Map();

    for (const line of core.linesOf(to)) {
      const ids = line.kind === 'agent' ? [line.conversation] : (line.kind === 'tool' || !line.workspace ? [] : (wsSetup.records.get(line.workspace)?.conversations || []).map((c) => c.id));

      ids.forEach((id) => out.set(id, line));
    }

    return out;
  }

  /** An automation's run as its owner is told of it, with its place while it waits: the note it was kept with says the place it had then. */
  function runSaid(run) {
    const line = run?.inLine ? core.waiting(['run', '', '', '', run.id].join(':'), { names: new Set([String(run.owner || '')]) }) : null;

    return line ? { ...run, note: line.text, line } : run;
  }

  /** Whether the first start of a conversation of a workspace waits, by itself or with its workspace. */
  function agentWaits(id, workspace) {
    const line = workspace ? core.waiting(['agent', workspace, '', id, ''].join(':')) : null;

    return !!workspace && (!!wsSetup.records.get(workspace)?.inLine || (!!line && !line.wake));
  }

  /** What still runs, by the names a person knows it by; one with no name of its own is only counted. */
  function stillRuns(names) {
    const named = names.filter(Boolean);
    const more = named.length && named.length < names.length ? [`${ names.length - named.length } more`] : [];

    return `still run${ names.length === 1 ? 's' : '' }${ named.length ? `: ${ [...named, ...more].join(', ') }` : '' }. Try again.`;
  }

  /**
   * Pause a workspace: its agents rested, its tools stopped, then its pod (the spec's G6). In that order, so that nothing
   * is stopped under an agent that could not be rested; asked again, it does what is left. Refused, it throws the reason
   * alone: the page that shows it says what was not paused.
   */
  async function pause(name, pausedBy = null) {
    const rows = Object.values((await api.conversationDoc(true))?.items || {}).filter((row) => row?.workspace === name && row.alive && !row.resting);
    const tools = (await api.toolNamespacesNow()).filter((ns) => ns.metadata?.labels?.[LABEL_TOOL_OF] === name && !ns.metadata.deletionTimestamp)
      .map((ns) => ({ kind: String(ns.metadata.labels[LABEL_TOOL] || ''), label: ns.metadata.annotations?.[USER_TOOL_LABEL_ANNOTATION] })).filter(({ kind }) => kind && kind !== LIVE_SLOT_KIND);
    const left = [];
    const failed = (id, called) => (e) => {
      log(`${ name } was not paused: ${ id }: ${ e.message || e }`);
      left.push(called);
    };

    await core.leave((entry) => entry.workspace === name);
    for (const row of rows) {
      await api.personAs(row.owner || api.workspaceOwnerOf(name), () => api.conversationRest(row.id)).catch(failed(row.id, row.tabTitle && identityQuoted(row.tabTitle)));
    }
    if (left.length) {
      throw failure(502, `${ left.length === 1 ? 'Its agent' : 'Its agents' } ${ stillRuns(left) }`);
    }
    for (const { kind, label } of tools) {
      await api.stopTool(name, kind).catch(failed(kind, label || capacityToolName(kind)));
    }
    if (left.length) {
      const agents = rows.length ? `${ rows.length === 1 ? 'Its agent' : 'Its agents' } stopped, but t` : 'T';

      throw failure(502, `${ agents }${ left.length === 1 ? 'his tool' : 'hese tools' } ${ stillRuns(left) }`);
    }

    const answer = await api.wsStartAsked(name, false, false, pausedBy).catch(async(e) => {
      // Of a workspace that is not there nothing runs; a Deployment that could not be read is a 404 too.
      if (e.status === 404 && !(await api.installationNamed(name))) {
        throw e;
      }
      log(`${ name } was not paused: ${ e.message || e }`);
      throw failure(502, `${ rows.length || tools.length ? 'Its agents and tools stopped, but it' : 'It' } still runs. Try again.`);
    });

    return {
      ...answer, paused: true, rested: rows.length, stopped: tools.map(({ kind }) => kind),
    };
  }

  return {
    ...core, who, local, places, setup, setupPlaced, setupAnswer, start, tool, toolAnswer, toolWaits, agent, agentWaits, conversationLines, runSaid, alone, pause,
    inside, waitsAs, wake, keptAs, woke, record,
  };
}
