// Dev extension API OpenAPI specification (GET /openapi.json).
//
// Kept beside server.mjs and checked against its routes by tests/openapi.test.mjs and
// tests/multiuser-p1-route-classes.test.mjs.

import { MESSAGE_TEMPLATES } from './workspace-setup.mjs';
import { AGENTS_API_PASS_READS, AGENTS_API_PASS_STREAMS } from './agents-api.mjs';
import { CLAUDE_CONNECTION_SPEC } from './claude-connection.mjs';

const OPENAPI_DEFAULT_REPO = process.env.DEV_REPO || 'rancher/dashboard';
const OPENAPI_LTE_APP = 'lte-workspace';

export const OPENAPI = {
  openapi: '3.1.0',
  info:    {
    title:       'Dev extension API',
    version:     '1',
    description: 'Workspaces and the harness my-work routes. Served by the dev-api Deployment in dev-system. Writes are made by the process holding its lease and carry `servedBy`; for the seconds that changes hands (a release) a write may be answered 503 with `Retry-After` and `retryInMs`, and nothing was written: send it again. While a restart of the agent pod\'s agents-api waits for structured turns to finish (up to 10 minutes), a call that needs the restarted one is answered 503 with `Retry-After` and `{ error, notYet: "held", busy, until, retryAfter }`: `busy` the replies it waits for (null when they cannot be listed), `until` the latest it waits (ISO, UTC), `retryAfter` seconds (at most 30), and `error` the same in words for logs, scripts and agents, with the time in UTC; a page writes its own from `busy` and `until`. Each operation\'s `x-dev-class` says who may call it (h anyone, p a person, a an administrator, w a workspace\'s or the agent\'s pod, s dev-api; `:<kind><n>` names the object). The header `x-dev-proof` is reserved for a workspace command\'s proof.',
  },
  paths: {
    /*
     * Workspaces, described because an agent can now take one and give it back.
     *
     * `tools` has had a rule and a CLI for a long time; a workspace had a POST nobody had
     * written down and no way to undo it. An agent given a URL and a sentence invents the rest,
     * which is the note at the top of this spec - so the pair is described rather than half of
     * it.
     */
    '/events': {
      get: {
        operationId: 'eventSocket',
        summary:     'Watch paths on a websocket: the same hub as /events/stream, where an upgrade survives the path in.',
        description: [
          'Send `{"sub": ["/a", "/b"]}` - the whole set, so a reconnect is one frame - and each',
          'path whose answer has changed arrives as `{"t": path, "r": revision, "d": answer}`,',
          'carrying exactly what a GET of that path returns. A beat every twelve seconds tells a',
          'quiet socket from a dead one. Use `/events/stream` where an upgrade does not get',
          'through, which through an apiserver service proxy it may not.',
        ].join(' '),
        responses: { 101: { description: 'The socket.' } },
      },
    },
    '/events/stream': {
      get: {
        operationId: 'eventStream',
        summary:     'Watch paths as server-sent events: the transport for a chain that will not carry a websocket.',
        description: [
          'Pass each path to watch as a repeated `sub` query parameter. The answer is a stream',
          'of `data:` frames, one per path whose answer has changed, each carrying exactly what',
          'a GET of that path returns - plus a beat every twelve seconds so a reader can tell a',
          'quiet stream from a dead one. `/events` is the same thing over a websocket.',
        ].join(' '),
        responses: { 200: { description: 'The stream, until the reader goes away.' } },
      },
    },
    '/housekeeping': {
      get: {
        operationId: 'readHousekeeping',
        summary:     'Whether this service tidies the node, and what its last sweep did.',
        description: [
          'About every ten minutes this removes trees whose workspace is gone, keeps the newest',
          'three node_modules templates and tags untagged artifacts. `housekeeping` is what a page',
          'reads to decide it need not do any of that itself: false on a cluster with no Apps',
          'Plus, when the workspaces mount cannot be written, or when the last sweep could not run.',
          '',
          '`last` is the last sweep: `skipped` names what stopped it, `installations` or `disk`',
          'stopping everything and `registrar` stopping only the removal of trees. `kept` is the',
          'trees it asked about and left, `tokens` what became of the Rancher tokens of the trees it took,',
          '`errors` what failed.',
          '',
          '`keeps` is this process\'s last fifty removals of a deleted workspace, newest last: its DELETE',
          '(`by: delete`, with its Rancher token) and its tree (`by: tree`, or `again`), with `artifacts`',
          '`kept`, `none` or `failed` and each token\'s `result`: `deleted`, `gone`, `shared`, `kept` or',
          '`failed`.',
        ].join('\n'),
        responses: { 200: { description: 'The flag, the cadence, the last sweep (null before the first) and the last removals.' } },
      },
    },
    '/registrar': {
      get: {
        operationId: 'readRegistrar',
        summary:     'The workspace projection this service keeps, as the sidebar draws it.',
        description: [
          'Every workspace with its role, its state and what it is for, as `{rev, changedAt,',
          'checkedAt, workspaces}`: `rev` moves when the list changes, `changedAt` is when it last',
          'did, `checkedAt` when it was last looked at (every 15 s while this process is well). Served',
          'from memory and pushed on the event socket when the list changes; the `dev-workspaces`',
          'ConfigMap holds the same list, written only when it changes.',
        ].join(' '),
        responses: { 200: { description: 'The list, with when it changed and when it was checked.' } },
      },
    },
    '/registrar/downstream': {
      get: {
        operationId: 'readDownstreamWorkspaces',
        summary:     'The workspaces whose Installation puts them on a cluster other than `local`: `{workspaces: [{name, cluster}]}`.',
        description: 'From the Installations this service watches (step 10), for the agent pod\'s registrar-state.sh, which reports their Deployments\' state into the registrar and skips its loop when there are none. A share or a preview is left out. 503 while the watch cannot vouch for its copy; the script then lists the Installations itself.',
        responses:   { 200: { description: 'The workspaces.' }, 503: { description: 'Not watching the Installations just now.' } },
      },
    },
    '/workspaces': {
      get: {
        operationId: 'listWorkspaces',
        summary:     'Every workspace, with its namespace, its App, which cluster it is on and which repository it is for.',
        responses:   { 200: { description: 'The workspaces.' } },
      },
      post: {
        operationId: 'createWorkspace',
        summary:     'Make a workspace, or start work in one: the one way either is done, for a page, an automation or an agent.',
        description: [
          'Answers once the workspace\'s Installation exists and - when `message` is given - its',
          'conversation is registered with the message queued. Everything after that is a *setup*',
          'dev-api carries through on its own, whether or not the caller is still there: the',
          'workspace rendered, its pod woken and waited for until it has cloned and installed, the',
          'pod prepared (skills, gh, tokens, checkout), the conversation\'s pane started, and the',
          'message seen taken - typed in if the pane started without reading it. Read it, or watch',
          'it on the event socket, at `/workspaces/{name}/setup`.',
          '',
          'A workspace that already exists is used as it is: the request then only starts the',
          'conversation. Work that has a `pr-<n>` workspace keeps it; otherwise a leased workspace',
          'wears its kind in its name (`lte-` is added when it fits), and the answer says the name it',
          'ended up with. Since step 17 a workspace is labelled with what it is for (kind, pr, issue,',
          'bug, repo, leased: see `GET /workspaces/for`). A review or a fix whose name is another',
          'repository\'s workspace goes to its own: the one its labels find, else one made under a',
          'name of its own (`lte-pr-222-<repository>`). Any other request whose name is another',
          'repository\'s workspace, and one with `create: false`, is a 409 that says whose it is.',
          '',
          '`repo` is what the workspace clones and what every page about it asks GitHub about.',
          `It defaults to ${ OPENAPI_DEFAULT_REPO }. The tree is called \`dashboard\` whatever the repository is;`,
          'read `git remote -v` and pass `gh -R owner/name` explicitly.',
          '',
          'The message: `prompt` is what is said (empty registers a conversation and says nothing).',
          '`title` names the conversation and is how an existing one is found; `conversation` names',
          'one by id instead. `find` is `title` (default), `any` (else the newest) or `none` (always a',
          'new one). `open` is what happens when the found one is running: `send` (default) types the',
          'message in, `leave` leaves it alone, `new` starts one beside it. A running conversation',
          'waiting on an answer is never typed into (409).',
          '',
          '`?wait=<seconds>` (at most 1500) answers once the setup has settled - done, waiting or',
          'failed - and `note` then says how it ended: what an automation\'s script prints.',
          '',
          'A message agents-api cannot take yet (its restart held for running replies, or a route it does not serve yet:',
          'what is a 503 with `notYet` elsewhere) is never a 503 here, since the workspace is made or found: the answer has',
          '`deferred: true` and `conversation: null`, the setup keeps it (`setup.pending`: `{ title, id?, cli?, at, until? }`',
          'each, `id` when its conversation was made already, `at` when it was kept or Retry was pressed, `until` while it',
          'is being given) with `setup.held` while it is held, and its `conversation` step gives it once agents-api can',
          'take it, trying for 15 minutes from `at`; then the setup fails and keeps it for Retry. A request that waits',
          '(`?wait=`) is answered with the conversation it went to.',
        ].join('\n'),
        requestBody: {
          content: {
            'application/json': {
              schema: {
                type:       'object',
                required:   ['name'],
                properties: {
                  name:       { type: 'string', description: 'Lowercase letters, numbers and dashes, 40 characters or fewer.' },
                  app:        { type: 'string', description: `The Apps Plus app to make it from. Defaults to ${ OPENAPI_LTE_APP }.` },
                  repo:       { type: 'string', description: `owner/name. Defaults to ${ OPENAPI_DEFAULT_REPO }.` },
                  title:      { type: 'string', description: 'What it is about, shown beside its name.' },
                  rancherUrl: { type: 'string', description: 'The Rancher its tools point at. Defaults to the one the newest workspace uses.' },
                  role:       { type: 'string', description: 'Which nav group it belongs in.' },
                  context:    { type: 'object', description: '{issue, pr, bug} the work is for: the skills are laid out for it and the workspace is labelled with it. Read off the name by default.' },
                  create:     { type: 'boolean', description: 'false: refuse (404) rather than make one that is not there.' },
                  message:    {
                    type:       'object',
                    properties: {
                      prompt:       { type: 'string' },
                      title:        { type: 'string' },
                      conversation: { type: 'string' },
                      from:         { type: 'string', description: 'Where it was started; goes into a new conversation\'s id.' },
                      context:      { type: 'string', description: 'Context the agent gets with the first message and the chat does not show.' },
                      cli:          { type: 'string', enum: ['', 'agy'] },
                      find:         { type: 'string', enum: ['title', 'any', 'none'] },
                      open:         { type: 'string', enum: ['send', 'leave', 'new'] },
                      template:     { type: 'string', enum: MESSAGE_TEMPLATES, description: 'Instead of prompt: a first message dev-api writes for `pr` (for `fix`, `issue`; for `doc`, `issue` of the repository whose docs the workspace\'s holds), with the person\'s edits; `ship` is live dev\'s release checklist, for an experiment.' },
                      pr:           { type: 'integer', description: 'The pull request a template is about; the workspace\'s own by default.' },
                      issue:        { type: 'integer', description: 'The issue a `fix` or a `doc` is about; a `fix`\'s is the workspace\'s own by default.' },
                      newTitle:     { type: 'string', description: 'What a conversation made new is called, when it differs from `title`.' },
                      once:         { type: 'string', description: 'Sent once for this key: a repeat says where the first went and does nothing.' },
                    },
                  },
                },
              },
            },
          },
        },
        responses: {
          200: { description: '{name, created, app, repo, conversation: {id, title, cli?, adapter, reused, delivery}, setup}. `cli` is what a new conversation was made with. `adapter` is always there: the runtime the agent pod wrote for a conversation this request made (`stream-json`, `acp` or `tmux`, from its owner\'s Structured chat setting), or \'\' when it wrote none (an agent pod from before) and for one found, whose runtime is on its listing row.' },
          400: { description: 'Something in the request is not what it says.' },
          404: { description: '`create: false`, or a `conversation` the workspace does not have.' },
          409: { description: 'The workspace is being deleted, the conversation is waiting on an answer, or the name is another repository\'s workspace and none can be made in its place.' },
        },
      },
    },
    '/workspaces/for': {
      get: {
        operationId: 'workspacesFor',
        summary:     'The workspaces that are one piece of work - a review of a pull request, the fix of an issue, a Jira bug - by their labels, newest first.',
        description: [
          'Read from the labels every workspace carries since step 17 of the data-model refactor',
          '(`dev.rancher.io/kind`, `/pr`, `/issue`, `/bug`, `/repo`, `/leased`), not from names: a',
          'leased workspace whose name had no room for `lte-` is found, and another repository\'s',
          'workspace of the same number is not. Ask for one of `pr`, `issue` or `bug`. A pull request\'s',
          `and an issue's number is one in \`repo\` (${ OPENAPI_DEFAULT_REPO } when absent); a Jira key is one`,
          'anywhere, and its repository is compared only when `repo` is given. An empty list is the',
          'answer for work with no workspace.',
        ].join('\n'),
        parameters: [
          { name: 'repo', in: 'query', schema: { type: 'string' }, description: `owner/name. Defaults to ${ OPENAPI_DEFAULT_REPO }.` },
          { name: 'pr', in: 'query', schema: { type: 'integer' }, description: 'A pull request: its review workspaces.' },
          { name: 'issue', in: 'query', schema: { type: 'integer' }, description: 'An issue: its fix workspaces.' },
          { name: 'bug', in: 'query', schema: { type: 'string' }, description: 'A Jira key, e.g. SURE-12345: its workspaces.' },
        ],
        responses: {
          200: { description: '{repo, pr, issue, bug, workspaces: [{name, repo, createdAt, kind, pr?, issue?, bug?, leased, labelled?}]}; `labelled: false` for a tree read off its name.' },
          400: { description: 'Not exactly one of pr, issue and bug, or a repository that is not owner/name.' },
        },
      },
    },
    '/workspaces/setup': {
      get: {
        operationId: 'listWorkspaceSetups',
        summary:     'Every setup dev-api holds: what is being made or started, where each got to, and why any stopped.',
        responses:   { 200: { description: '{setups: [...]}, newest first.' } },
      },
    },
    '/workspaces/{name}/setup': {
      get: {
        operationId: 'getWorkspaceSetup',
        summary:     'One workspace\'s setup: its step, state (working, waiting, failed, done), note, error, said and conversations.',
        description: [
          '`error` is what the step last failed with, for logs and agents; `said` is a sentence for the person about it, or',
          '\'\' when there is none, and the only one a page shows.',
          'While a step waits on a restart of agents-api held for running replies (the 503 with `notYet: "held"`), the setup',
          'has `held: { busy, until }`, the same facts, and its `note` (still trying) or `error` (waiting to try again) says',
          'them in words for agents. It has no `held` once the step goes on, fails for another reason, is tried again, or',
          'the hold ends. Waits on agents-api (held, a route it lacks, a refused connection) are not attempts: the setup',
          'goes on as soon as agents-api can be asked, and fails after 15 minutes of them.',
        ].join('\n'),
        responses:   { 200: { description: '{name, setup} - setup is null when there is none.' } },
      },
    },
    '/workspaces/{name}/setup/retry': {
      post: {
        operationId: 'retryWorkspaceSetup',
        summary:     'Try a stopped or waiting setup again now, from the step it stopped at.',
        responses:   { 200: { description: 'The setup.' }, 404: { description: 'No setup.' } },
      },
    },
    '/workspaces/{name}/rancher-token': {
      post: {
        operationId: 'giveWorkspaceRancherToken',
        summary:     'A dashboard\'s Rancher token for a setup waiting on one. Refused from inside a workspace.',
        responses:   { 200: { description: 'Taken; a waiting setup goes on.' } },
      },
    },
    '/workspaces/{name}/rancher-token/claim': {
      post: {
        operationId: 'claimWorkspaceRancherToken',
        summary:     'Claim the mint of the Rancher token a setup waits on, `{"by": "<tab>"}`: only the holder mints, so a wait costs one token.',
        description: 'One claimant holds it until the token arrives or a minute passes; the holder asking again is told it holds it. Answers `{name, claimed, retryInMs, why}` with a 200 whoever wins. Refused from inside a workspace.',
        responses:   { 200: { description: '{name, claimed, retryInMs, why}.' }, 400: { description: 'No `by`.' } },
      },
    },
    '/workspaces/{name}/presence': {
      post: {
        operationId: 'sayWorkspaceShown',
        deprecated:  true,
        summary:     'Does nothing: the idle stop it held off is gone. Answered for the pages of the release before; removed in the next.',
        responses:   { 200: { description: '{}.' } },
      },
    },
    '/workspaces/{name}/proofs': {
      post: {
        operationId: 'mintProof',
        summary:     'A ticket for one command in this workspace: `{"origin": "dev-shell"|"page", "conversation"?}`.',
        description: 'Good once, for ten seconds, in the name of the workspace\'s owner. `dev-shell` is minted for the agent pod and `page` for a person; never for the workspace\'s own pod. /seed/dev-proof trades it at external-services-api before the command starts. 503 while no proof key is here: the command runs without one.',
        responses:   { 200: { description: '`{ ticket, expires }`.' }, 400: { description: 'No origin, or `setup`, which dev-api mints itself.' }, 403: { description: 'Not this caller\'s to mint.' } },
      },
    },
    '/workspaces/{name}/node-modules': {
      post: {
        operationId: 'linkNodeModules',
        summary:     'node_modules for the tree, linked from its owner\'s template of `?hash=` (the first twelve hex of yarn.lock\'s sha1).',
        description: 'Only the workspace\'s own pod asks. `linked`, `copied` (a link failed), `none` (no template), `exists` (the tree has node_modules) or `refused`.',
        responses:   { 200: { description: '`{ state, why? }`.' } },
      },
    },
    '/workspaces/{name}/node-modules/template': {
      post: {
        operationId: 'keepNodeModulesTemplate',
        summary:     'The owner\'s template of `?hash=`, linked from the tree\'s own install, when there is none.',
        responses:   { 200: { description: '`{ state: made|exists|none|refused|failed, why? }`.' } },
      },
    },
    '/workspaces/{name}/prepare': {
      post: {
        operationId: 'prepareWorkspace',
        summary:     'Prepare its pod - skills, gh, tokens, checkout - unless it already is for this pod and these skills. `?force=1` redoes it.',
        responses:   { 200: { description: '{prepared, skipped}.' }, 409: { description: 'Its pod is not up.' } },
      },
    },
    '/workspaces/{name}/review/deepen': {
      post: {
        operationId: 'deepenWorkspaceReview',
        summary:     'The Review tab\'s deepening: more of the checkout\'s default branch until it meets the branch\'s history, run under a setup proof so a private repository\'s fetch is answered. Moves no branch.',
        responses:   { 200: { description: '{name, outcome: found|failed|none}.' }, 409: { description: 'Its pod is not up.' } },
      },
    },
    '/workspaces/{name}/running': {
      post: {
        operationId: 'setWorkspaceRunning',
        summary:     'Start or pause it: `{"running": true|false}`. `"manual": true` marks a person\'s Restart, after which nothing restarts it automatically.',
        description: 'With `"running": false, "pause": true` its agents are rested and its tools stopped as well. A start may have to wait for room: `room` is `wait`, or left out (it waits while this Rancher is full), `now` (it starts anyway; at full an administrator\'s alone), or `open` (a page that only shows it: while busy or full neither started nor put in line, answered `held`; nor is one an administrator paused with a reason, answered `pausedBy`: {by, reason}, which the workspace\'s row has too while it stays paused). `front` puts it next.',
        responses:   { 200: { description: '{name, running}, with `line` when it waits, `held` or `pausedBy` when it was only opened, or `paused`, `rested` and `stopped`.' }, 404: { description: 'No such workspace.' }, 502: { description: 'Not paused: what still runs.' } },
      },
    },
    '/workspaces/{name}/pause': {
      get: {
        operationId: 'getWorkspacePause',
        summary:     'What pausing it would lose: `doing`, what it is at now, largest loss first, and `ask`, whether a person should be asked first. `idleSince` when it is at nothing.',
        responses:   { 200: { description: '{name, what, doing: [{kind, since, what, tool}], ask, idleSince, mayPause, needsReason}. `what` is what the pages call it.' } },
      },
    },
    '/workspaces/me/pause': {
      get: {
        operationId: 'getMyToolPause',
        summary:     'The same for `?tool=`, one of the caller\'s own tools that belongs to no workspace.',
        responses:   { 200: { description: '{name: "me", tool, doing, ask, mayPause}.' } },
      },
    },
    '/workspaces/me/running': {
      post: {
        operationId: 'pauseMyTool',
        summary:     'Pause one of the caller\'s own tools that belongs to no workspace: `{"running": false, "pause": true, "tool": "u-<name>"}`.',
        responses:   { 200: { description: '{name: "me", tool, running: false, paused: true}.' }, 400: { description: 'Anything but a pause.' } },
      },
    },
    '/capacity': {
      get: {
        operationId: 'getCapacity',
        summary:     'How much of this Rancher is in use and what waits for room: `level` ok, busy or full, the line in the order it starts, what uses the most, and which workspaces are slowed.',
        description: 'Other people\'s work is a count and a share, never a name, except to an administrator. A reading that failed is `ok` with a `note`. Every `share` of `users`, `others` and `rest` is a part of the one of what is short, and together they are never more. On the event stream: pushed when the line moves, and with each reading.',
        responses:   { 200: { description: '{level, since, reason, note, line, ahead, settingUp, ended, slowed, people, processor, memory, nodes, users, others, rest, checkedAt}.' } },
      },
    },
    '/capacity/line': {
      post: {
        operationId: 'changeCapacityLine',
        summary:     'Start now, or take out of the line, what waits: `{"do": "start"|"take-out", "ids": [...]}`. Its owner may, or an administrator; while this Rancher is full only an administrator starts one.',
        responses:   { 200: { description: '{done, refused: [{id, why}], line}.' }, 400: { description: 'Neither, or no ids.' } },
      },
    },
    '/workspaces/{name}/start': {
      get: {
        operationId: 'getWorkspaceStart',
        summary:     'Where a local workspace\'s start is, from its Deployment, newest pod and that pod\'s events, and dev-api\'s one restart of a start that stalls.',
        description: '`state`: stopped, starting, slow (dev-api restarts it once), cannot, running, or unknown (a preview, another cluster, being made or removed). `step`: pod, schedule, images, containers, since `since` (ms). `images`: {pulled, total, pulling}. `cause`: no-room, unplaced (a refusal room does not cure), image, crash, stuck-twice, with `quote` the cluster\'s words or the log\'s last lines. `restarted`: {at, step}. Times are ms; what does not apply is \'\' or null.',
        responses:   {
          200: { description: '{name, state, step, since, images, cause, quote, restarted, runningSince, startedAt}.' }, 404: { description: 'No such workspace.' },
        },
      },
    },
    '/workspaces/{name}/role': {
      put: {
        operationId: 'setWorkspaceRole',
        summary:     'Which nav group it is in: `{"role": "review"}`.',
        responses:   { 200: { description: '{name, role}.' } },
      },
    },
    '/workspaces/{name}/stage': {
      put: {
        operationId: 'holdWorkspaceStage',
        summary:     'Hold its stage by hand, `{"stage": "review"}`, or let it go, `{"stage": null}`.',
        description: 'The one write of a manual stage (step 9): merged into the stage store as this workspace\'s record, never replacing the store. A held stage keeps `basis`, the hard derivation it was chosen against, and stands until a hard derivation other than that one comes; letting go stores what the rules say now. Runs the status tick and answers the status; records `by` when ui-aggregator-api named the caller, and the `stage.changed` event. A bug\'s stage is its Jira ticket\'s and is not held here.',
        responses:   {
          200: { description: '{record, status, refreshed}.' }, 400: { description: 'Not a stage of its kind.' }, 404: { description: 'No status for it.' }, 409: { description: 'Not a review or a fix, or not written.' },
        },
      },
    },
    '/workspaces/{name}': {
      delete: {
        operationId: 'deleteWorkspace',
        summary:     'Remove a workspace and release everything it holds.',
        description: [
          'Its conversations, its tools (a dev server stops now, not through the teardown), its',
          'Installation (whose Bundle takes the namespace), its shares and its credentials binding,',
          'and the Rancher token minted for it, deleted by the token itself: only the one it holds, and',
          'only when no other workspace holds it too (`tokens`, each `deleted`, `gone`, `shared`, `kept`',
          'or `failed`; a failure does not stop the delete).',
          'With `?tree=1` its tree on the node goes too, its artifacts kept under .artifacts first;',
          'without it the tree stays, listed as a workspace with nothing running, until somebody',
          'deletes it from the page - what an agent giving back a workspace it borrowed wants.',
        ].join('\n'),
        responses: { 200: { description: '{deleted, conversations, tree, tokens}.' }, 404: { description: 'Nothing of that name.' } },
      },
    },
    /*
     * Tools. The most-used routes in this API and the least described, which is the wrong way
     * round: `bin/tools` inside a workspace calls exactly these, and so does the Tools page.
     */
    '/tools': {
      get: {
        operationId: 'listTools',
        summary:     'Every tool running anywhere, with its workspace, lease and address.',
        responses:   { 200: { description: 'The tools.' } },
      },
    },
    '/rancher-master': {
      get: {
        operationId: 'rancherMaster',
        summary:     'rancher/dashboard master, in front of a Rancher: where it is and which build it serves.',
        description: [
          'One for every workspace. Open `url` to try something against master instead of building',
          'master yourself. `status.current` is the commit being served, `status.head` is master now',
          '(its build lands about 15 minutes after the push), and `status.paused` / `status.pin` say',
          'whether a person has held it on an earlier build. Signing in is that Rancher\'s own.',
        ].join('\n'),
        responses: { 200: { description: 'Where it is, or `installed: false`.' } },
      },
    },
    '/tools/me': {
      get: {
        operationId: 'listMyPersonalTools',
        summary:     'The caller\'s standing personal tool hooks (`scope: personal`) merged with their live pod state.',
        responses:   { 200: { description: '{ workspace: "me", tools }' } },
      },
    },
    '/tools/me/{kind}': {
      get: {
        operationId: 'readMyPersonalTool',
        summary:     'Live state of one of the caller\'s standing personal tools.',
        responses:   { 200: { description: 'The personal tool state.' } },
      },
      post: {
        operationId: 'startMyPersonalTool',
        summary:     'Start one of the caller\'s standing personal tools (no workspace lease expiry).',
        responses:   { 200: { description: 'The started personal tool.' } },
      },
      delete: {
        operationId: 'stopMyPersonalTool',
        summary:     'Stop one of the caller\'s running standing personal tools.',
        responses:   { 200: { description: 'Stopped.' } },
      },
    },
    '/tools/me/{kind}/logs': {
      get: {
        operationId: 'readMyPersonalToolLogs',
        summary:     'Pod logs for one of the caller\'s standing personal tools. `?tail=` to bound it.',
        responses:   { 200: { description: 'The log.' } },
      },
    },
    '/tools/{workspace}': {
      get: {
        operationId: 'workspaceTools',
        summary:     'All four kinds for one workspace, running or not.',
        description: [
          'Always four entries, because "not running" is an answer: a page offering to start one',
          'needs to know it is not there. The shared browser is always present and is not leased.',
        ].join('\n'),
        responses: { 200: { description: 'The tools for that workspace.' } },
      },
    },
    '/tools/{workspace}/{kind}': {
      get: {
        operationId: 'toolState',
        summary:     'One tool: whether it is there, whether it answers, and when its lease ends. `noRoom` when no node has room for its pod yet; `problem`, a sentence for a person, when it will not start by waiting.',
        responses:   { 200: { description: 'The tool.' } },
      },
      post: {
        operationId: 'startTool',
        summary:     'Start a tool, or renew the one already there.',
        description: [
          'Idempotent on purpose: asking twice gets the tool and a fresh lease rather than an',
          'error about a namespace that exists.',
          '',
          'Three of the four kinds are per workspace and can be started freely. `browser` is one',
          'Chromium every workspace drives - two agents in it at once are in each other\'s tabs,',
          'so take a context of your own rather than the default one.',
        ].join('\n'),
        responses: { 200: { description: 'The tool, with its lease.' } },
      },
      delete: {
        operationId: 'stopTool',
        summary:     'Release a tool now rather than at the end of its lease.',
        responses:   { 200: { description: 'Released. The shared browser answers without releasing anything.' } },
      },
    },
    '/tools/{workspace}/{kind}/renew': {
      post: {
        operationId: 'renewTool',
        summary:     'Extend the lease on a tool that is already running.',
        responses:   { 200: { description: 'The tool, with the new lease.' } },
      },
    },
    '/tools/{workspace}/{kind}/stop': {
      post: {
        operationId: 'adminStopUserTool',
        summary:     'Admin-only stop of a person\'s running user tool with a required reason.',
        responses:   { 200: { description: 'Stopped and owner notified.' } },
      },
    },
    '/tools/{workspace}/{kind}/logs': {
      get: {
        operationId: 'toolLogs',
        summary:     'What the tool\'s pod has printed. `?tail=` to bound it.',
        responses:   { 200: { description: 'The log.' } },
      },
    },
    /*
     * The live slot (live dev, Phase 1; always on since 2026-11-16): the one `extension-live` tool, which builds
     * this extension from lte-live's checkout and serves its last good build. `bin/live` reads these.
     */
    '/live': {
      get: {
        operationId: 'liveSlot',
        summary:     'Who holds the live slot, what its tool is doing, and where its build is.',
        description: [
          '`state` is off (nothing holds it), starting, waiting (for the workspace\'s install, or the load gate),',
          'building, ok, failed (the build before it is still served), or stopping. `build` is the tool\'s own',
          'status: `build` the last attempt, `current` the newest good build, `serving` what its entry serves (a',
          'held build while a hold lasts), `startedAt` when the last attempt started, `ms` how long it took, the',
          'first `errors`, and the commit (`sha`, `dirty`). Pushed on the hub as the tool reports each build.',
          'It is always on: dev-api keeps it running on lte-live (made from main when it is not there), and POST and',
          'DELETE /tools/{workspace}/extension-live are refused. `plugin` is the live UIPlugin while the slot is held:',
          'absent (a person\'s tab creates it once a build is served), present, stale (dev-api moves it), unknown.',
          '`release` is the release runner\'s (Phase 5b), held or not: `state` idle, queued or waiting (a shipped sha',
          'in `pending`), building (the Job\'s `steps` and the end of its `log`), published, ready (the charts index',
          'lists it), failed (`why`), skipped or dropped; `index.newest` is the newest version the charts index lists.',
          '`release.live` says why the live build of the commit last shipped failed, and is empty otherwise.',
        ].join('\n'),
        responses: { 200: { description: 'The slot, or `state: off`.' } },
      },
    },
    '/live/shipped': {
      post: {
        operationId: 'liveShipped',
        summary:     'Ship pushed main: build and publish this commit as a release.',
        description: [
          'The `ship` message template\'s last step, `{"sha": "<the commit pushed to main>"}`, from the pod of the',
          'workspace that holds the live slot (any other caller is refused). dev-api\'s release runner reads the',
          'version the commit names and, when it is newer than the charts index\'s newest, builds it in Job',
          'dev-release-<version> in that workspace\'s namespace: the tests, build-pkg, the charts site, and a push of',
          '`charts` only if the commit is on main. It installs nothing. The answer is `release` (as on GET /live) and',
          '`note`, a sentence on what the runner will do.',
        ].join('\n'),
        responses: { 200: { description: '{ release, note }' }, 400: { description: 'Not a whole sha.' }, 403: { description: 'Not from the slot\'s workspace.' }, 409: { description: 'Nothing holds the slot.' } },
      },
    },
    '/live/hold/{minutes}': {
      post: {
        operationId: 'liveSlotHold',
        summary:     'Keep serving the build served now while you measure it: 1 to 30 minutes, 0 lets go.',
        description: 'From the slot\'s own workspace, or a page. The tool\'s lease is made to outlast the hold.',
        responses:   { 200: { description: 'The slot, with `build.hold`.' }, 409: { description: 'Nothing holds the slot.' } },
      },
    },
    '/skills': {
      get: {
        operationId: 'listSkills',
        summary:     'Every skill the agents run on, which are overridden here, and the repository: {skills, version, repo, source, failure}.',
        description: [
          'Read from the skills repository and cached; an override is a copy kept in this',
          'cluster that wins over the repository\'s. See skills.ts. `source` is chosen (skillsRepo) or default (the',
          'published chart\'s); `failure` is why the last read failed while a saved copy is used. ?check=1 reads it now.',
        ].join('\n'),
        responses: { 200: { description: 'The skills.' } },
      },
    },
    '/actions': {
      get: {
        operationId: 'readActions',
        summary:     'The action buttons as the person set them: per context the actions on its button, the shipped actions edited, and their own.',
        responses:   { 200: { description: '{ actions: { contexts, edited, custom } }' } },
      },
      put: {
        operationId: 'saveActions',
        summary:     'Keep the action buttons, whole.',
        description: 'Takes `{ actions }`, the whole document; what a page saves from Edit actions. Every page and every prompt dev-api sends reads it from then on.',
        responses:   { 200: { description: '{ ok }' }, 400: { description: 'Not a document.' }, 413: { description: 'Over 256 KB.' } },
      },
    },
    '/prompts': {
      get: {
        operationId: 'readPrompts',
        summary:     'The prompt templates the cards and the rail send, with any local edits.',
        responses:   { 200: { description: 'The prompts.' } },
      },
    },
    '/system/agent-pods': {
      get: {
        operationId: 'listAgentPods',
        summary:     'Every agent pod: each person\'s that multi-user phase 3 made, and the adopted one (P3.12, for Go back).',
        description: 'Administrators. `state` is GET /me/agent\'s, `running` how many conversations and automation runs a stop would cut off, `adopted` true for `dev-agents/agent`, and `version` the Workbench release that made the pod (written when its Deployment is made, never after), \'\' for the adopted one.',
        responses:   { 200: { description: '`[{ owner, userId, name, pod, state, running, adopted, version }]`, `pod` as `<namespace>/<name>`.' } },
      },
    },
    '/access': {
      get: {
        operationId: 'listAccess',
        summary:     'List people and Rancher groups with Workbench access (admin only).',
        responses:   { 200: { description: '`{ users, groups }`.' } },
      },
    },
    '/access/users': {
      post: {
        operationId: 'grantUserAccess',
        summary:     'Give a Rancher user Workbench access, creating their workbench-user binding and Workbench project.',
        responses:   { 200: { description: '`{ ok, userId, owner, crbName, project }`.' } },
      },
    },
    '/access/users/{id}': {
      delete: {
        operationId: 'revokeUserAccess',
        summary:     'Remove a user\'s Workbench access and scale down their workloads (S18).',
        responses:   { 200: { description: '`{ ok, userId, scaledDown, removedBindings }`.' }, 503: { description: 'Who has access could not be read, so nothing was changed.' } },
      },
    },
    '/access/groups': {
      post: {
        operationId: 'grantGroupAccess',
        summary:     'Give a Rancher group Workbench access via workbench-user ClusterRoleBinding.',
        responses:   { 200: { description: '`{ ok, id, name, crbName }`.' } },
      },
    },
    '/access/groups/{id}': {
      delete: {
        operationId: 'revokeGroupAccess',
        summary:     'Remove a Rancher group\'s Workbench access and sweep revoked users.',
        responses:   { 200: { description: '`{ ok, id, crbName }`.' } },
      },
    },
    '/access/rancher-users': {
      get: {
        operationId: 'searchRancherUsers',
        summary:     'Search Rancher users by query substring (`?q=`).',
        responses:   { 200: { description: '`{ users }`.' } },
      },
    },
    '/access/rancher-groups': {
      get: {
        operationId: 'searchRancherGroups',
        summary:     'Search Rancher groups by query substring (`?q=`).',
        responses:   { 200: { description: '`{ groups }`.' } },
      },
    },
    '/access/check': {
      get: {
        operationId: 'checkAccess',
        summary:     'Check whether the authenticated caller has Workbench access.',
        responses:   { 200: { description: '`{ authenticated, allowed, access, admin, userId, owner, removed, groupName, accessVia }`.' } },
      },
    },
    '/people': {
      get: {
        operationId: 'listPeople',
        summary:     'List people and the configured Rancher group with Workbench access (admin only).',
        responses:   { 200: { description: '`{ people, group, users, groups }`.' } },
      },
      post: {
        operationId: 'givePersonAccess',
        summary:     'Give a Rancher user Workbench access.',
        responses:   { 200: { description: '`{ ok, userId, owner, crbName, project }`.' } },
      },
    },
    '/people/search': {
      get: {
        operationId: 'searchPeople',
        summary:     'Search Rancher users by query substring (`?q=`).',
        responses:   { 200: { description: '`{ users }`.' } },
      },
    },
    '/people/groups': {
      get: {
        operationId: 'searchPeopleGroups',
        summary:     'Search Rancher groups by query substring (`?q=`).',
        responses:   { 200: { description: '`{ groups }`.' } },
      },
    },
    '/people/hooks-summary': {
      get: {
        operationId: 'readPeopleHooksSummary',
        summary:     'Cluster summary count of people with hooks and total hooks (admin only, counts only).',
        responses:   { 200: { description: '`{ peopleWithHooks, totalHooks }`.' } },
      },
    },
    '/people/group': {
      put: {
        operationId: 'setAccessGroup',
        summary:     'Set the Rancher group that grants Workbench access.',
        responses:   { 200: { description: '`{ ok, id, name, crbName }`.' } },
      },
      delete: {
        operationId: 'clearAccessGroup',
        summary:     'Remove the configured Rancher group for Workbench access and sweep revoked users.',
        responses:   { 200: { description: '`{ ok, removed }`.' } },
      },
    },
    '/people/{id}': {
      delete: {
        operationId: 'removePersonAccess',
        summary:     'Remove a person\'s Workbench access with a reason and scale down their workloads (S18).',
        responses:   { 200: { description: '`{ ok, userId, scaledDown, removedBindings }`.' }, 503: { description: 'Who has access could not be read, so nothing was changed.' } },
      },
    },
    '/people/{id}/restore': {
      post: {
        operationId: 'restorePersonAccess',
        summary:     'Restore a removed person\'s Workbench access.',
        responses:   { 200: { description: '`{ ok, userId, owner, crbName, project }`.' } },
      },
    },
    '/people/{id}/stop-agent': {
      post: {
        operationId: 'stopPersonAgent',
        summary:     'Stop a person\'s agent pod with a required reason.',
        responses:   { 200: { description: '`{ ok, userId, target, stopped }`.' } },
      },
    },
    '/people/{id}/data': {
      delete: {
        operationId: 'removePersonData',
        summary:     'Remove a removed person\'s kept data with a required reason.',
        responses:   { 200: { description: '`{ ok, userId, removed }`.' } },
      },
    },
    '/people/{id}/old-copies/{kind}': {
      delete: {
        operationId: 'removePersonOldCopy',
        summary:     'Remove one old copy from an adopted person\'s sheet.',
        responses:   { 200: { description: '`{ ok, userId, kind }`.' } },
      },
    },
    '/people/{id}/hooks': {
      get: {
        operationId: 'listPersonHooks',
        summary:     'List a person\'s hook metadata only (admin only; never returns source or error text).',
        responses:   { 200: { description: '`{ userId, total, failing, adminDisabledCount, allDisabled, allDisabledBy, allDisabledAt, hooks }`.' } },
      },
    },
    '/people/{id}/hooks/disable': {
      post: {
        operationId: 'disablePersonAllHooks',
        summary:     'Turn off all of a person\'s hooks with a required reason (admin only).',
        responses:   { 200: { description: '`{ ok, userId, allDisabled, at }`.' }, 400: { description: 'Reason is required.' } },
      },
    },
    '/people/{id}/hooks/enable': {
      post: {
        operationId: 'enablePersonAllHooks',
        summary:     'Turn all of a person\'s hooks back on with a required reason (admin only).',
        responses:   { 200: { description: '`{ ok, userId, allDisabled, at }`.' }, 400: { description: 'Reason is required.' } },
      },
    },
    '/people/{id}/hooks/{hookId}/disable': {
      post: {
        operationId: 'disablePersonHook',
        summary:     'Turn off one of a person\'s hooks with a required reason (admin only).',
        responses:   { 200: { description: '`{ ok, userId, hookId, enabled, adminDisabled, at }`.' }, 400: { description: 'Reason is required.' }, 404: { description: 'Hook not found.' } },
      },
    },
    '/people/{id}/hooks/{hookId}/enable': {
      post: {
        operationId: 'enablePersonHook',
        summary:     'Turn one of a person\'s hooks back on with a required reason (admin only).',
        responses:   { 200: { description: '`{ ok, userId, hookId, enabled, adminDisabled, at }`.' }, 400: { description: 'Reason is required.' }, 404: { description: 'Hook not found.' } },
      },
    },
    '/me': {
      get: {
        operationId: 'readMe',
        summary:     'The caller\'s own record (multi-user phase 2): `{ owner, userId, name, agentPod, adopted, moved }`, with `finishedBy` and `agentFor` when they apply.',
        description: [
          'A record exists only once Workbench is set up. Before that every caller is answered 409',
          '`{ error, finish }`, `finish` being `setup`, or `whose` while notes and chats of an earlier setup are here and nothing',
          'says whose (POST /system/adopt), and the page draws the gate from it. `agentPod` is the caller\'s own agent pod (phase 3): `dev-agents/agent` for the person adopted from before',
          '(`adopted: true`), else `dev-u-<id>/agent`. `agentFor` is the name of the person whose agent this Rancher\'s is, for a',
          'caller with no pod (\'\' when nobody\'s is). `finishedBy` is `{ owner, name, setup }` when another administrator\'s Finish',
          'adopted them. Reading it never makes a record.',
        ].join('\n'),
        responses:   {
          200: { description: 'The record.' },
          403: { description: 'The caller is not a person.' },
          409: { description: 'Workbench is not set up: `{ error, finish }`.' },
          503: { description: 'dev-api could not read the person records.' },
        },
      },
    },
    '/me/agent': {
      get: {
        operationId: 'readMyAgent',
        summary:     'The caller\'s own agent pod (multi-user phase 3): `{ pod, adopted, state, reason, message, since, restart, places }`.',
        description: [
          '`pod` is `dev-agents/agent` for the person adopted from before (`adopted: true`), else `dev-u-<id>/agent`. `state` is',
          'stopped, starting, restarting, running, failed or no-room; a failure has `reason` (unplaceable, image, stopped, refused,',
          'missing, slow) and the cluster\'s own `message`. `refused`, with a `message` for the person, is `dev-agents/agent` while',
          'they are no administrator: only one may reach that pod. `since` is when the current start or restart began. `restart` is',
          '`{ pending, workspaces, busy }`: whether the pod waits to restart to mount `workspaces`, and what runs in it meanwhile',
          '(`{ kind, id, title, state, workspace }`). `places` is `{ credential, login }`, each `{ namespace, name }`: where this',
          'person\'s agent credential and Claude login are, the one place every reader and writer uses. The pod asks it too.',
        ].join('\n'),
        responses:   {
          200: { description: 'The pod.' },
          403: { description: 'The caller is not a person.' },
          409: { description: 'Workbench\'s update is not finished: `{ error, finish }`.' },
          503: { description: 'The records, the migrations or the workspaces could not be read.' },
        },
      },
    },
    '/me/token-ends': {
      get: {
        operationId: 'readMyTokenEnds',
        summary:     'When the caller\'s own saved tokens end, and whether they still work: `{ tokens, workspaces }`.',
        description: [
          '`tokens` is by connection (`github`, `jira`, `confluence`, `figma`, `registry`, `agent`), each `{ state, endsAt, checkedAt,',
          'refusedAt }`: `state` is `ok`, `refused`, or `forbidden` (Jira or Confluence knows the token and does not let its account in),',
          'and `endsAt` is \'\' when its provider does not say, which is not "never". Each is',
          'checked once a day from the cluster; one that is not saved, or that no provider has answered for yet, is absent. `github` has',
          '`copies`, the cluster\'s release Secrets that hold the same token. `workspaces` names the Rancher token their workspaces share',
          '(`{ token, via, owner }`, `token` its name alone), for the page to renew. Never a value.',
        ].join('\n'),
        responses:   { 200: { description: 'The list.' }, 403: { description: 'The caller is not a person.' } },
      },
    },
    '/me/agent/start': {
      post: {
        operationId: 'startMyAgent',
        summary:     'Start the caller\'s own agent pod, making what it needs first; answers as GET /me/agent. The adopted person\'s always runs.',
        responses:   { 200: { description: 'The pod, as GET /me/agent.' }, 409: { description: 'Not on this cluster, or the update is not finished.' } },
      },
    },
    '/me/agent/restart': {
      post: {
        operationId: 'restartMyAgent',
        summary:     'Restart the caller\'s own agent pod now to mount the workspaces it waits for, stopping what runs in it; answers as GET /me/agent.',
        responses:   { 200: { description: 'The pod, as GET /me/agent.' }, 409: { description: 'The adopted person\'s pod, which is never restarted for a workspace.' } },
      },
    },
    '/me/browser': {
      get: {
        operationId: 'readMyBrowser',
        summary:     'The caller\'s own GitHub browser pod (multi-user phase 4): `{ pod, namespace, service, adopted, desktopUrl, state, reason, message, since }`.',
        responses:   { 200: { description: 'The browser pod.' } },
      },
    },
    '/me/browser/start': {
      post: {
        operationId: 'startMyBrowser',
        summary:     'Start the caller\'s own GitHub browser pod on demand; answers as GET /me/browser. The adopted browser is untouched.',
        responses:   { 200: { description: 'The browser pod, as GET /me/browser.' }, 409: { description: 'Not on this cluster.' } },
      },
    },
    '/me/ranchers/ec2': {
      get: {
        operationId: 'readMyEc2Ranchers',
        summary:     'The caller\'s own EC2 Ranchers (from `dev-u-<id>/rancher-ec2`, or `dev-system/dev-rancher-ec2` for the adopted person).',
        responses:   { 200: { description: '{ instances, at }' } },
      },
      put: {
        operationId: 'writeMyEc2Ranchers',
        summary:     'Write the caller\'s own EC2 Ranchers list into `dev-u-<id>/rancher-ec2`.',
        responses:   { 200: { description: '{ instances, at }' } },
      },
    },
    '/system/fs': {
      get: {
        operationId: 'systemFsList',
        summary:     'Read-only directory listing from the adopted agent pod (administrators only). Query `?path=/...`.',
        responses:   { 200: { description: '{ path, pod, namespace, entries, omitted, total }: the pod is the one that was read.' }, 403: { description: 'Administrators only.' } },
      },
    },
    '/system/fs/file': {
      get: {
        operationId: 'systemFsFile',
        summary:     'Read-only file contents (base64) from the adopted agent pod (administrators only). Query `?path=/...`.',
        responses:   { 200: { description: '{ path, kind, size, base64 }' }, 403: { description: 'Administrators only.' } },
      },
    },
    '/me/agent-credential': {
      put: {
        operationId: 'writeMyAgentCredential',
        summary:     'The Rancher token the caller\'s own agent acts with, `{ spec: { token, user, tokenId } }`; answers `{ place, user, tokenId }`, never the token.',
        description: 'Written where GET /me/agent\'s `places.credential` says, for the caller alone. Only the person\'s own page writes it: `user` must be theirs, and their agent pod or a workspace is refused.',
        responses:   {
          200: { description: 'Written: `place` is `<namespace>/<name>`.' },
          403: { description: 'Not the caller\'s own `user`, or not their page.' },
          409: { description: 'Workbench\'s update is not finished.' },
          422: { description: 'The spec is not a token, user and token id.' },
          503: { description: 'The migrations could not be read, or the Secret could not be written.' },
        },
      },
    },
    '/me/private-workspaces': {
      get: {
        operationId: 'readMyPrivateWorkspaces',
        summary:     'The caller\'s own private workspaces (multi-user phase 3): `{ workspaces: [{ name, tree, made }] }`.',
        description: 'A private workspace is a folder in its person\'s home, `tree` as their agent pod sees it, and a record in their namespace: no pod, tools or Installation. Every person has `hooks`, made the first time their pod starts. Only the caller\'s are listed, whoever the caller is.',
        responses:   { 200: { description: 'The caller\'s.' }, 409: { description: 'Workbench\'s update is not finished.' } },
      },
    },
    // Machines (designs/machines/spec.md): the person's SSH machines and the workspaces on their folders. The agent pod
    // may list them and make and read a machine workspace; everything else here is the page's (403 to the agent pod).
    '/me/machines': {
      get: {
        operationId: 'listMyMachines',
        summary:     'The caller\'s machines: `{ machines: [{ id, name, host, port, user, signIn, publicKey?, pinned, state, detail, tools, signedOut, made, workspaces }] }`.',
        description: 'No secret of any kind. `state` is `new` (not pinned), `connecting`, `connected`, `key-refused`, `password-refused`, `host-key-changed` or `unreachable`, as the last check said or as the agent pod noticed since, whichever is newer; `tools` has `tmux`, `claude` and `agy`, each its version, false when not found, or null when no check read it. `signedOut` names the CLIs (`claude`, `agy`) whose last chat turn on the machine ended for want of their sign-in there; a turn that goes through clears it. `workspaces` are `[{ name, folder, made, url }]`. Only the caller\'s, whoever the caller is. The agent pod may call this.',
        parameters:  [{ name: 'whole', in: 'query', schema: { type: 'boolean' }, description: 'Answer `whole` too: whether that is every machine on record, false when a record does not read.' }],
        responses:   { 200: { description: 'The caller\'s.' } },
      },
      post: {
        operationId: 'addMyMachine',
        summary:     'Add a machine: `{ name, host, port?, user, signIn: "key" | "password" }`, the port 22 unless given. The page\'s only.',
        responses:   { 201: { description: '`{ machine }`, `state: "new"`, with `publicKey` (`ssh-ed25519 … workbench-<id>`) for a key.' }, 400: { description: 'A field that is not what it should be.' }, 403: { description: 'Not the person\'s page.' } },
      },
    },
    '/me/machines/{id}': {
      delete: {
        operationId: 'removeMyMachine',
        summary:     'Remove a machine: its workspaces\' chats and terminals stop, its key, password, pin and records are deleted. The page\'s only.',
        responses:   { 200: { description: '`{ removed: true, authorizedKeysComment, notEnded?, said? }`: the comment of the authorized_keys line to take out by hand, and the chats that could not be ended, for the page to try again.' }, 404: { description: 'Not one of the caller\'s.' } },
      },
    },
    '/me/machines/{id}/scan': {
      post: {
        operationId: 'scanMyMachine',
        summary:     'The host key the machine offers now, `{ type, fingerprint }`, for the person to compare before it is pinned. The page\'s only.',
        responses:   { 200: { description: '`{ type, fingerprint }`, the fingerprint `SHA256:…`.' }, 404: { description: 'Not one of the caller\'s.' } },
      },
    },
    '/me/machines/{id}/pin': {
      post: {
        operationId: 'pinMyMachine',
        summary:     'Pin the host key: `{ fingerprint }`, the one the person confirmed. The page\'s only.',
        responses:   { 200: { description: '`{ machine }`.' }, 409: { description: 'The machine offers another key now; nothing is pinned.' } },
      },
    },
    '/me/machines/{id}/password': {
      post: {
        operationId: 'setMyMachinePassword',
        summary:     'Keep a password machine\'s password in the caller\'s agent pod: `{ password }`. It is in no answer or log. The page\'s only.',
        responses:   { 204: { description: 'Kept.' }, 400: { description: 'Not one line of up to 4096 characters.' }, 409: { description: 'Before the pin, or a key machine.' } },
      },
    },
    '/me/machines/{id}/check': {
      post: {
        operationId: 'checkMyMachine',
        summary:     'Connect once and say how it went: `{ state, detail, tools, at }`. The page\'s only.',
        description: '`{ signIn: "key" }` takes a machine that has never connected back to the key from a password it was given.',
        responses:   { 200: { description: '`{ state, detail, tools, at }`. A refusal\'s `detail.methods` is what the machine takes, such as `publickey,password`.' }, 409: { description: 'Before the pin, or `signIn` on a password machine that has connected.' } },
      },
    },
    '/me/machines/{id}/use-key': {
      post: {
        operationId: 'useKeyOnMyMachine',
        summary:     'On a password machine, append Workbench\'s key to the user\'s authorized_keys and try it alone. The page\'s only.',
        responses:   { 200: { description: '`{ signIn, accepted, publicKey }`: on true the machine signs in with the key and its password is deleted. `publicKey` is the line appended to authorized_keys either way.' }, 409: { description: 'Before the pin, or a key machine.' } },
      },
    },
    '/me/machines/{id}/folders': {
      get: {
        operationId: 'listMyMachineFolders',
        summary:     'A folder of a connected machine and the names of the folders in it: `{ folder, folders }`. The page\'s only.',
        description: '`?folder=` is absolute or from `~/`; without it, the user\'s home.',
        responses:   { 200: { description: '`{ folder, folders }`, the folder as the machine resolved it.' }, 400: { description: 'No such folder there.' }, 409: { description: 'The machine is not connected.' } },
      },
    },
    '/me/machines/{id}/workspaces': {
      post: {
        operationId: 'createMachineWorkspace',
        summary:     'Make a workspace on a folder of one of the caller\'s machines: `{ name, folder }`. The agent pod may call this.',
        description: '`folder` is absolute or from `~/`, and must already be a folder on the machine. Name the workspace for the folder, unless that name is taken. The answer\'s `url` is the workspace\'s page.',
        responses:   {
          201: { description: '`{ workspace: { name, machine, folder, made, url } }`, the folder as the machine resolved it.' },
          400: { description: '"No folder <path> on <machine>", or a name or folder that cannot be one.' },
          404: { description: 'Not one of the caller\'s machines.' },
          409: { description: 'The name is taken, or the machine is not connected (`state` says which it is).' },
        },
      },
    },
    '/me/machine-workspaces/{name}': {
      get: {
        operationId: 'readMyMachineWorkspace',
        summary:     'A machine workspace: `{ workspace, machine: { id, name, state, detail, tools, signedOut, signIn }, terminals }`. Each terminal is `{ tab, title, made }`, with `running` while its machine is connected: true when something other than the shell runs in it. The agent pod may call this.',
        responses:   { 200: { description: 'The workspace.' }, 404: { description: 'Not one of the caller\'s.' } },
      },
      delete: {
        operationId: 'removeMyMachineWorkspace',
        summary:     'Remove a machine workspace: its chats and terminals end and its record goes; the folder and the chats\' transcripts on the machine stay as they were. The page\'s only.',
        responses:   { 200: { description: '`{ removed: true, notEnded?, said? }`: the chats that could not be ended, for the page to try again.' }, 404: { description: 'Not one of the caller\'s.' } },
      },
    },
    '/me/machine-workspaces/{name}/terminals': {
      post: {
        operationId: 'addMyMachineTerminal',
        summary:     'Open a terminal tab in a machine workspace: `{ title? }`, `Terminal <n>` unless titled. Every browser has the same tabs. The page\'s only.',
        responses:   { 201: { description: '`{ terminal: { tab, title, made } }`.' }, 404: { description: 'Not one of the caller\'s.' }, 409: { description: 'As many tabs as one workspace keeps are open.' } },
      },
    },
    '/me/machine-workspaces/{name}/terminals/{tab}': {
      patch: {
        operationId: 'renameMyMachineTerminal',
        summary:     'Retitle a terminal tab: `{ title }`, one line of up to 80 characters. The page\'s only.',
        responses:   { 200: { description: '`{ terminal }`.' }, 400: { description: 'No title.' }, 404: { description: 'Not one of the caller\'s, or no such tab.' } },
      },
      delete: {
        operationId: 'closeMyMachineTerminal',
        summary:     'Close a terminal tab: its tmux session on the machine ends by its exact name, and the tab goes. The page\'s only.',
        responses:   { 200: { description: '`{ removed: true }`.' }, 404: { description: 'Not one of the caller\'s, or no such tab.' } },
      },
    },
    '/me/machine-workspaces/{name}/terminals/{tab}/terminal': {
      get: {
        operationId: 'openMyMachineTerminal',
        summary:     'A terminal tab\'s WebSocket, in the protocol of a conversation\'s terminal (`/conversations/{id}/terminal`), run on the machine in tmux. The page\'s only.',
        description: 'The ask (`cols`, `rows`) is the path\'s last segment, as a conversation terminal\'s is. A refusal is a Status on channel 3 and a close. The aggregator\'s stream kind is `machine-terminal`.',
        responses:   { 101: { description: 'Switching protocols.' }, 426: { description: 'Not an upgrade.' }, 404: { description: 'Not one of the caller\'s, or no such tab.' } },
      },
    },
    '/me/hooks': {
      get: {
        operationId: 'listMyHooks',
        summary:     'List the caller\'s live hooks in `dev-u-<uid>` with runtime status, admin-off state, and notices.',
        responses:   { 200: { description: '{ hooks, totalBytes, adminOff, notices }' } },
      },
    },
    '/me/hooks/status': {
      get: {
        operationId: 'readMyHooksStatus',
        summary:     'Summary runtime status of the caller\'s live hooks.',
        responses:   { 200: { description: '{ hooks, counts, adminOff, updatedAt }' } },
      },
    },
    '/me/hooks/context': {
      get: {
        operationId: 'readMyHooksContext',
        summary:     'Active conversation-hook prompt context markdown for the caller (16 KiB budget).',
        responses:   { 200: { description: '{ version, count, truncated, bytes, budget, markdown, hooks }' } },
      },
    },
    '/me/hooks/workspace': {
      post: {
        operationId: 'openMyHooksWorkspace',
        summary:     'Ensure the caller\'s private `hooks` workspace (`h-hooks-*`), lay in `HOOKS.md` and hook mirrors, and open a conversation.',
        responses:   { 200: { description: '{ workspace, tree, conversationId, synced }' } },
      },
    },
    '/me/hooks/{id}': {
      get:    { operationId: 'readMyHook', summary: 'Read one hook, its metadata, runtime status, and version list.', responses: { 200: { description: '{ id, source, meta, status, versions }' }, 404: { description: 'Hook not found.' } } },
      put:    { operationId: 'saveMyHook', summary: 'Validate and save a hook to `dev-u-<uid>` and version history (rate-limited).', responses: { 200: { description: '{ id, version, meta, source }' }, 400: { description: 'Validation error.' }, 429: { description: 'Rate limit exceeded.' } } },
      delete: { operationId: 'deleteMyHook', summary: 'Delete a hook from `dev-u-<uid>` and remove its workspace mirror.', responses: { 200: { description: '{ ok, id }' }, 404: { description: 'Hook not found.' } } },
    },
    '/me/hooks/{id}/enable': {
      post: { operationId: 'enableMyHook', summary: 'Enable a hook.', responses: { 200: { description: '{ id, enabled, meta }' }, 404: { description: 'Hook not found.' } } },
    },
    '/me/hooks/{id}/disable': {
      post: { operationId: 'disableMyHook', summary: 'Disable a hook.', responses: { 200: { description: '{ id, enabled, meta }' }, 404: { description: 'Hook not found.' } } },
    },
    '/me/hooks/{id}/state': {
      post: { operationId: 'setMyHookState', summary: 'Set a hook\'s enabled state (`{ enabled }`).', responses: { 200: { description: '{ id, enabled, meta }' }, 404: { description: 'Hook not found.' } } },
    },
    '/me/hooks/{id}/versions': {
      get: { operationId: 'listMyHookVersions', summary: 'List saved versions of a hook (last 10 plus last working).', responses: { 200: { description: '{ id, versions }' } } },
    },
    '/me/hooks/{id}/restore': {
      post: { operationId: 'restoreMyHookVersion', summary: 'Restore a previous version of a hook (`{ version }`).', responses: { 200: { description: '{ id, version, restoredFrom, meta, source }' }, 404: { description: 'Version not found.' } } },
    },
    '/me/hooks/{id}/revert': {
      post: { operationId: 'revertMyHookVersion', summary: 'Alias for restoring a previous version of a hook (`{ version }`).', responses: { 200: { description: '{ id, version, restoredFrom, meta, source }' }, 404: { description: 'Version not found.' } } },
    },
    '/me/hooks/{id}/status': {
      post: { operationId: 'reportMyHookStatus', summary: 'Record browser runtime status for a hook without mutating its ConfigMap.', responses: { 200: { description: '{ id, status }' } } },
    },
    '/me/hooks/{id}/storage': {
      post: { operationId: 'accessMyHookStorage', summary: 'Read or write per-hook KV storage (`{ op, key, value }`).', responses: { 200: { description: 'Storage response.' } } },
    },
    '/me/hooks/repo': {
      get: { operationId: 'readMyHooksRepo', summary: 'Read the caller\'s private hooks repository sync configuration and last sync status.', responses: { 200: { description: '{ repo, branch, lastPush, lastPull, lastCommit, lastError, hookCount }' } } },
      put: { operationId: 'saveMyHooksRepo', summary: 'Save or clear the caller\'s private hooks repository slug (`owner/name`).', responses: { 200: { description: 'Updated repository sync state.' }, 400: { description: 'Invalid repository slug.' } } },
    },
    '/me/hooks/repo/push': {
      post: { operationId: 'pushMyHooksRepo', summary: 'Push all of the caller\'s hooks to their private GitHub repository (creating it as private if missing).', responses: { 200: { description: '{ changed, commit, repo, branch, created, hookCount, uploaded, removed, state }' }, 409: { description: 'Repository is public.' } } },
    },
    '/me/hooks/repo/pull': {
      post: { operationId: 'pullMyHooksRepo', summary: 'Pull hooks from the caller\'s private GitHub repository and upsert them into hook storage.', responses: { 200: { description: '{ repo, branch, commit, applied, errors, state }' }, 404: { description: 'Repository or hooks.json not found.' } } },
    },
    '/me/hook-events': {
      get:  { operationId: 'listMyHookEvents', summary: 'List custom hook events from the caller\'s bounded ring buffer (filter by source, type, since, limit).', responses: { 200: { description: '{ events, total }' } } },
      post: { operationId: 'emitMyHookEvent', summary: 'Emit a custom hook event into the caller\'s ring buffer and owner-scoped Automations (`hook.<source>.<type>`).', responses: { 200: { description: '{ event }' }, 400: { description: 'Validation error.' }, 413: { description: 'Payload exceeds 16 KiB.' }, 429: { description: 'Rate limit exceeded.' } } },
    },
    '/me/session-asks': {
      get:  { operationId: 'listMySessionAsks', summary: 'List active generic session-expired asks for the caller.', responses: { 200: { description: '{ asks }' } } },
      post: { operationId: 'upsertMySessionAsk', summary: 'Create or update an active session-expired ask surfaced in the Notifications bell.', responses: { 200: { description: '{ ask }' }, 400: { description: 'Validation error.' }, 409: { description: 'Maximum active asks reached.' }, 429: { description: 'Rate limit exceeded.' } } },
    },
    '/me/session-asks/{id}': {
      delete: { operationId: 'deleteMySessionAsk', summary: 'Clear an active session-expired ask by id.', responses: { 200: { description: '{ ok, deleted }' } } },
    },
    '/hooks/guide': {
      get: { operationId: 'readHooksGuide', summary: 'Read the canonical HOOKS.md guide text.', responses: { 200: { description: '{ version, markdown }' } } },
    },
    '/hooks/stock/{path}': {
      get: { operationId: 'readHooksStockRoute', summary: 'Inspect a stock Workbench route for hook authoring.', responses: { 200: { description: 'Stock route descriptor and starter template.' }, 404: { description: 'Unknown stock route.' } } },
    },
    '/me/owner': {
      get: {
        operationId: 'readMeOwner',
        summary:     'The caller\'s owner name alone, as text/plain, for a script with no JSON reader.',
        responses:   { 200: { description: 'The owner name and a newline.' } },
      },
    },
    // The caller's own defaults (P2.11): laid over the cluster's, which the same paths without /me set (administrators).
    '/me/comment-style': {
      put: { operationId: 'commentStyleSaveMine', summary: 'Change your own comment profile; every key is optional.', responses: { 200: { description: 'The profile kept.' }, 409: { description: 'Workbench\'s update is not finished.' } } },
    },
    '/me/agent-defaults': {
      get: { operationId: 'agentDefaultsMine', summary: 'Read your own CLI defaults: `{ cli, claude: { model, effort, mode }, agy: { ... } }`.', responses: { 200: { description: 'The defaults.' } } },
      put: { operationId: 'agentDefaultsSaveMine', summary: 'Change your own CLI defaults: `{ cli?, claude?, agy? }`, merged.', responses: { 200: { description: 'The defaults kept.' }, 400: { description: 'A value its CLI does not take.' } } },
    },
    '/me/actions': {
      put: { operationId: 'saveActionsMine', summary: 'Keep your own action buttons, whole: `{ actions }`.', responses: { 200: { description: '{ ok }' }, 400: { description: 'Not a document.' } } },
    },
    '/me/prompts/{name}': {
      put:    { operationId: 'savePromptMine', summary: 'Your own copy of one prompt template: `{ template }`.', responses: { 200: { description: '{ ok }' }, 400: { description: 'The prompt is empty.' } } },
      delete: { operationId: 'dropPromptMine', summary: 'Drop your copy; everyone\'s shows again.', responses: { 200: { description: '{ ok }' } } },
    },
    '/me/skills/{name}': {
      put: { operationId: 'saveSkillMine', summary: 'Your own copy of one file of a skill: `{ path?, content }`, laid out in your workspaces alone. Committing is PUT /skills/{name}.', responses: { 200: { description: '{ ok, overridden, version }' } } },
    },
    '/me/skills/{name}/reset': {
      post: { operationId: 'resetSkillMine', summary: 'Drop your copy of one file (`{ path }`, SKILL.md by default).', responses: { 200: { description: '{ ok, overridden, version }' } } },
    },
    '/me/secrets': {
      patch: { operationId: 'patchSecretsMine', summary: 'Change keys of your own secret store, from the page only: `{ data: { KEY: value | null } }`, null taking a key out.', responses: { 200: { description: '`{ changed, at, copies }`: the key names, never a value; `copies`, for a replaced GitHub token, the cluster\'s release Secrets that held the old one, each `{ name, updated }`.' }, 403: { description: 'Not a person on the page.' } } },
    },
    '/prefs/{owner}/layout': {
      get:    { operationId: 'readLayout', summary: 'My Work\'s layout for a person: `{ layout, source }`, `source` own, cluster or default (`layout` \'\'). Watchable.', responses: { 200: { description: 'The layout.' } } },
      put:    { operationId: 'saveLayout', summary: 'Write the layout whole: the YAML as the body (`curl --data-binary @layout.yaml`), or `{ layout }` as JSON.', responses: { 200: { description: 'The layout as read back.' }, 400: { description: 'Not a layout.' }, 409: { description: 'Workbench\'s update is not finished.' } } },
      delete: { operationId: 'dropLayout', summary: 'Back to the cluster\'s layout, or the default.', responses: { 200: { description: 'The layout as read back.' } } },
    },
    '/system/network-source': {
      get: {
        operationId: 'networkSource',
        summary:     'dev-api\'s own: the apiserver proxies it here so dev-api learns the apiserver\'s address toward pods (NetworkPolicies, P1.10).',
        description: 'Answers `{ ok: true }` to anyone, and records the caller\'s address only for a request dev-api itself is waiting on.',
        responses:   { 200: { description: '`{ ok: true }`' } },
      },
    },
    '/system/proof-key/rotate': {
      post: {
        operationId: 'rotateProofKey',
        summary:     'A new key for the command proof; the current one becomes the previous, so what was just signed still holds.',
        description: 'For an incident (a ticket used twice). external-services-api reads the key again within 30 s of the kubelet updating its mount, which takes up to about a minute; until then a ticket signed with the new key is refused, and commands run without credentials and say so.',
        responses:   { 200: { description: '`{ rotated: true, at }`. Never a key.' } },
      },
    },
    '/system/calls': {
      get: {
        operationId: 'readSystemCalls',
        summary:     'What this process has been calling, a minute at a time.',
        description: [
          'Every outbound call counted by kind - `k8s:list pods`, `github:graphql`, `exec:agents',
          'sessions.sh new`, `hub:read /workspaces/status` - over the last `minutes` whole',
          'minutes (default 5, at most 30). `perMinute` is each kind\'s rate, `groups` the same summed by',
          'the part before the colon, `covered` how many minutes the figures are over. The measure the',
          'data-model refactor checks each step against. `inbound` is the same for the requests this',
          'process answered, by who sent them: `ui-aggregator-api:` for a request the aggregator vouched',
          'for with its token (step C3), `direct:` for every other, `refused:` for a caller claim it could',
          'not prove. `callers` is that gate: whose claims are believed, how many were, the last refusal.',
          '`informer` (step 10) is each watched kind\'s copy: whether it is `current` and its watch `open`, how',
          'many `items`, and since the start how many `lists` (`relists` of them), `gone` (410s), `watches`',
          'opened, `reconnects` (watches the apiserver ended), `drops`, `errors`, `events` and `bookmarks`.',
          '`renders` (step 11) is the Installations rendered since the start: `counts` by result (`wrote` a',
          'Bundle, `stamped` only, `held` for a value nobody gives, `failed`), the latest twenty with the',
          'Installation and why (`setup` or `changed`), and what is `waiting` for its change to settle.',
          '`lease` (step 12) is the `dev-system/dev-api-holder` Lease as this process sees it: whether it `holds`',
          'it, the `holder` (pod, address), the Lease `object` (its holderIdentity, renewTime, leaseTransitions),',
          'and since the start `took`, `lost` (`transitions` both), `acquired`, `renewed`, `takeovers`,',
          '`renewFailures`, `conflicts` (409s), `released`, `lastError` and `lastLoss`. `forwarded` is the writes',
          'this process passed to the holder, by route and the holder\'s status; `unreachable`, the ones answered',
          '503 because no holder could be reached, by route; `refused`, by route and why (`hop`: passed on already).',
          '`guard` (multi-user phase 1) is the route guard: its `mode` (`report` or `enforce`), every caller `seen` by',
          'class, `wouldRefuse` keyed `<class> <route> <from>` with `n`, `status`, `why`, `first` and `last`, the',
          '`last` twenty one by one, and how many were `enforced` and how many it `failed` to decide.',
          '`workspaceCompat` counts the calls a workspace\'s pod made on a person\'s route without a proof, which',
          'passed as its owner: its `mode` (`compat`, `report` or `enforce`), the `count`, and the `calls` by route and workspace.',
          '`borrowed` (multi-user phase 2) counts, `since` this process started, each time something was done for a person',
          'it was not proven to be. R2 deleted the fallbacks R1 counted, so `standingOwner`, `onlyStore`, `newestOwner` and',
          '`adminLegacyOwner` stay 0; `legacyPlace` counts a kind read where it was before the person had their own (no',
          'record yet, or a copy migration that has not moved it).',
        ].join('\n'),
        parameters:  [{ name: 'minutes', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 30 } }],
        responses:   { 200: { description: 'The rates.' } },
      },
    },
    '/system/adopt': {
      post: {
        operationId: 'adoptFreshInstall',
        summary:     'Set Workbench up: make the record of whoever its first places are for.',
        description: [
          'Administrators. That is whoever had them before, when a removal kept the folders, though somebody else is setting it up',
          'now; else the caller. Another administrator gets a record and places of their own on their first route. While there are',
          'notes and chats here and nothing says whose, it is a 409 with `finish: \'whose\'` until the body answers: `mine: true` for',
          'the caller\'s, `mine: false` for places of their own, with what is here left as it is and shown to nobody. The next',
          'administrator with no record is then asked the same: `GET /me` answers them that 409. An administrator with a home of',
          'their own here, with something of theirs in it, is not asked and gets that. For anybody else a Workbench that is set up',
          'changes nothing, and answers whose record that is. With `done`, dev-system\'s setup marker is then given `doneAt` and',
          'what `done` holds.',
        ].join('\n'),
        requestBody: {
          required: false,
          content:  {
            'application/json': {
              schema: {
                type:       'object',
                properties: {
                  mine: { type: 'boolean' },
                  done: { type: 'object', properties: { pluginUid: { type: 'string' }, version: { type: 'string' } } },
                },
              },
            },
          },
        },
        responses:   {
          200: { description: '`{ adopted: true, owner, userId, name, wrote, doneAt }`: whose record it is, which need not be the caller\'s; `doneAt` with `done` only.' },
          409: { description: 'Nothing says whose the data here is: `{ error, finish: \'whose\' }`.' },
          502: { description: 'Workbench is set up, and the marker could not be written; ask again.' },
          503: { description: 'What is here could not be read; ask again.' },
        },
      },
    },
    '/system/agents-api': {
      get: {
        operationId: 'readAgentsApi',
        summary:     'Whether dev-api can reach agents-api, the agent pod\'s state service, and what it last did to keep it running.',
        description: [
          'agents-api is reached at `url` (the `dev-agents/agents-api` Service) with a token the pod',
          'mints. The conversation listing reads it at least every minute; when a read finds it not',
          'answering or not knowing the token, the process holding the automations lease runs',
          '`state-api.sh start` in the agent pod, and `restart` when it is older than `wantVersion` or',
          'does not serve the path asked for, backing off from 30 s to 10 min between execs. `reachable`',
          'is whether anything answered, `ok` whether the answer was usable; `startedBy` is `dev-api`',
          'while the process answering is the one this dev-api started, else `unknown`; `lastStart` is',
          'the last exec (`verb`, `pod`, what it `said`), `lastError` why the last read was not usable,',
          '`retryAt` when the next exec may run. `stream` is the change stream the listing follows',
          '(`open`, `since`, `frames` on this connection, `frameAt`, why the last one `ended`), and',
          '`listing` what it holds of the list: its `rev` and `at`, how many `conversations` and',
          '`orphans` (state files whose conversation has ended, which the document does not carry), and',
          'when the whole list was last read (`readAt`). Read again first when the last answer is more',
          'than half a minute old. `features` is what the process that answered last says it does beyond',
          'its version (`X-State-Features`; `adapter-at-birth`: a start\'s asked runtime goes to a',
          'conversation that has never run, and to no other, so only then does dev-api ask for one), and',
          '`restartHeld` a restart waiting for structured turns, `{ since, busy, until }`, or null.',
        ].join('\n'),
        responses: { 200: { description: '{ url, reachable, ok, version, wantVersion, startedBy, pid, holder, hasToken, answeredAt, lastStart, lastError, errorAt, retryAt, features, restartHeld, stream, listing }' } },
      },
    },
    '/system/releases': {
      get: {
        operationId: 'readReleases',
        summary:     'The release this process runs, and the copies of each release\'s source kept for a rollback.',
        description: [
          'Live dev Phase 5a. `release` is what GET / names: the `version` key of this process\'s source mount, read',
          'at start, `verified` when the mount still held the server the loader started (else `why`). `copies` is',
          'what is under `root` (`/dev-workspaces/.release`), newest release first: for each of dev-api,',
          'external-services-api and ui-aggregator-api that has one, when it was copied (`at`), each key\'s `bytes`',
          'and `sha256` as on the disk now, and `intact`, whether that is still what was copied. Every process',
          'copies its own release\'s keys off its mount once; the Lease holder copies the other two services\'',
          'sources from their ConfigMaps. The newest `keep` releases are kept, and the one running here. `last` is',
          'what the last look did for each service (`copied`, `present`, `absent`, `skipped` or `failed`, and why),',
          '`sweep` what the last sweep kept and removed, `pending` whether this process\'s own copy is still to make.',
        ].join('\n'),
        responses: { 200: { description: '{ release, verified, why, mount, root, keep, pending, checkedAt, last, sweep, copies }' } },
      },
    },
    '/system/external-services-api': {
      get: {
        operationId: 'readExternalServicesApi',
        summary:     'Whether dev-api can reach external-services-api, which holds the GitHub token and store, and what that service counts.',
        description: [
          'Since step B1 every GitHub call is external-services-api\'s (the `dev-system/external-services-api`',
          'Service); dev-api calls it with a token it mints for that service\'s audience. `reachable` is',
          'whether it answered last, `downSince` when it stopped, `lastError` why; `hasToken` and',
          '`tokenExpiresAt` are dev-api\'s token for it (never the token). `stream` is its change stream,',
          'which dev-api follows to push GitHub changes to pages; `store` what dev-api last heard on it',
          '(`gen`, `rev`, `items`) and when it last said who wants what (`wantedAt`). `calls` is the',
          'service\'s own GET /system/calls for `minutes` (default 5): where the `github:*` calls are counted.',
          '`credentials` (step B3) is its GET /system/credentials: how many requests from workspaces\' git and',
          'gh it answered and refused, and the last of each (workspace, owner, route, when); never a token.',
        ].join('\n'),
        parameters:  [{ name: 'minutes', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 30 } }],
        responses:   { 200: { description: 'What dev-api sees of the service, and its call counts.' } },
      },
    },
    '/system/stats': {
      get: {
        operationId: 'readSystemStats',
        summary:     'Memory and disk on the node this runs on.',
        description: [
          'The two numbers behind the resource bars, from the same sources the harness at',
          'the harness used: `/proc/meminfo` for memory (MemTotal less MemAvailable, so the',
          'page cache is not counted as used) and `df -B1` for the disk.',
          '',
          'The disk is the workspaces mount, which is the node hostPath every checkout lives on -',
          'the one that actually fills up. Memory is the node\'s, since a pod shares its /proc.',
          '',
          'A source that cannot be read reports zero rather than failing: `ok` is false when',
          'neither could be read at all.',
        ].join('\n'),
        responses: { 200: { description: 'Totals and used bytes.' } },
      },
    },
    '/system/health': {
      get: {
        operationId: 'readSystemHealth',
        summary:     'What is running and what needs attention: the status chip\'s source.',
        description: [
          '`services`: dev-api, external-services-api and ui-aggregator-api by their Deployments and pods,',
          'the aggregator\'s APIService (from its discovery: while it is unavailable no namespace finishes',
          'deleting), the agent pod, the shared browser and the access policies (`policies`: down while one does not refuse what',
          'it must, tried by dry run), each `{ id, label, state, reason }` with `state` ready, starting, down,',
          'missing or unknown (could not be read). `github`: how many of the stores in dev-system have GH_TOKEN',
          '(`holding`), never a store\'s name. `cli`: whether the shared Claude login is',
          'signed in and Antigravity installed, from the last /system/usage read. `callers`: the route guard\'s',
          'refusals, and `warn` while report mode is set where enforcing is the default. `proofs`: command tickets',
          'redeemed and `reused`, with `warn` once one was used twice. `rolls`: the workspaces waiting to restart',
          'onto a new pod template, and why. `storeMounts`: the dev-system Deployments that read a person\'s secret',
          'store (S24), by name, with `warn` while any does. `network`: the NetworkPolicies kept, and `rolledBack`',
          'with `warn` for one put back because it cut its target off. `images`: the workspaces whose Installation',
          'names an image other than the workspace App\'s (`released`), as `outside`, with `warn` while any does (N5.1).',
          '`attention` counts what a person should act on. Never a value from a store. Read at most every 15 seconds',
          'for everyone.',
          'Multi-user phase 2: `update.finish` is `needed` (or `setup`, with nothing to adopt) while person-adopt, owners,',
          'secret-store, person-docs or automation-defs is not applied, and \'\' once each is; `people` says per person whether',
          'external-services-api can read their store; `env.secretOwner` whether dev-api\'s Deployment still sets the env R2',
          'deletes, with `warn` while it does; `drift` a line per kept copy changed after it was copied.',
          '`agentsApi.restartHeld`: `{ since, busy, until, pods }` while a restart of agents-api (for a new seed, or a call that',
          'found it older or without a route) waits for the structured turns it would cut (`busy` of them, null when they cannot',
          'be listed), at most ten minutes from `since`, so until `until`; null otherwise.',
        ].join('\n'),
        responses: { 200: { description: '`{ at, release, services, github, cli, callers, proofs, storeMounts, network, images, rolls, update, people, env, drift, attention, agentsApi }`' } },
      },
    },
    '/claude/connection': CLAUDE_CONNECTION_SPEC,
    '/system/agent-tools': {
      get: {
        operationId: 'readAgentTools',
        summary:     'Whether the agent pod can run Claude Code yet, and how far its install has got.',
        description: [
          'agents-api\'s `/tools`, read in the agent pod: `ready` when a `claude` a pane can run is there (in the panes\'',
          'home or on the PATH), `installing` while the pod\'s one install holds its lock, `step` (apt, claude, npm, agy,',
          'kubectl, done or failed; \'\' when none has run), `bytes` of `total` for Claude Code\'s download so far (the',
          'compressed one when `compressed`; -1 bytes when there is none), `since` and `stepSince` in epoch ms, and',
          '`error`, the last failure. A first boot over a slow link takes minutes; a pane started meanwhile is a 503 that',
          'says it is still being installed. 503 when agents-api cannot be read.',
        ].join('\n'),
        responses: { 200: { description: '`{ at, ok, ready, installing, step, since, stepSince, bytes, total, compressed, claudeVersion, attempt, error }`' } },
      },
    },
    '/assistant/messages': {
      post: {
        operationId: 'assistantPostPicks',
        summary:     'An ask\'s picks, posted by its agent: kept as one Idea for that ask and pushed to the Assistant.',
        description: [
          'From the agent pod, as the ask\'s staged instructions say (assistant-prompts.mjs ANSWER_FORMAT). `?conversation=` is',
          'the asking conversation (its pane\'s $MC_SESSION). Body `{ kind: "suggestion", ask, plan, picks: [{ ref: "owner/repo#n",',
          'title, why, effort, next }], followups: [...] }`: at most 5 picks and 3 follow-ups, words only - a pick\'s button is the',
          'Workbench card\'s own. 400 says what is wrong.',
        ].join('\n'),
        responses:   { 200: { description: '`{ ok, key, picks }`.' }, 400: { description: 'What is wrong with the body.' } },
      },
    },
    '/assistant': {
      get: {
        operationId: 'assistantFeed',
        summary:     'What the Assistant says to the person: its messages, and the agents asking them now.',
        description: [
          'Each message is about one thing (`key`), with why: a review asked of the person by name (the events poll),',
          'an automation\'s run as it moves, an agent stopped on a question (read live from the conversations document).',
          'Written by dev-api\'s own code, so none of it costs an agent run. Levels: asking, needs, fyi, idea; the most',
          'pressing first, then the newest. `resolvedAt` marks one done elsewhere. `line` is a run\'s place while it waits',
          'for room (GET /capacity). Watchable: pushed when it moves.',
        ].join('\n'),
        responses:   { 200: { description: '`{ messages: [{ id, key, fp, kind, level, title, text, why, url, subject, source, conversation, workspace, state, line?, result, at, updatedAt, resolvedAt? }], at }`.' } },
      },
    },
    '/system/usage': {
      get: {
        operationId: 'readPlanUsage',
        summary:     'How much of the Claude plan\'s weekly allowance is used.',
        description: [
          'What the CLI\'s own `/usage` reports, read in the caller\'s own agent pod with their own Claude login',
          '(the token stays there) at most every five minutes: `claude.week` is the weekly limit',
          'across models as `{ percent, resetsAt }`, with the five-hour session and the per-model',
          'weekly limits beside it where the plan has them. A read that fails keeps the last numbers,',
          'with `error` and `staleSince` saying so. Since multi-user phase 3 every caller reads their own (GET /me/usage).',
        ].join('\n'),
        responses: { 200: { description: 'The plan\'s windows, and when they were read.' } },
      },
    },
    '/me/usage': {
      get: {
        operationId: 'readMyUsage',
        summary:     'The caller\'s own plan usage (multi-user phase 3): `{ claude, agy, staleSince }`.',
        description: [
          '`claude` and `agy` are GET /system/usage\'s blocks, read in the caller\'s own pod with their own logins; `agy` is',
          'absent until Antigravity has been read. While their pod is stopped nothing is read there, and the last reading is',
          'served with `staleSince`, when it was taken; \'\' while the pod runs. Nobody else\'s reading is ever answered.',
        ].join('\n'),
        responses: { 200: { description: 'The caller\'s own plan usage.' } },
      },
    },
    '/conversations': {
      get: {
        operationId: 'readConversations',
        summary:     'Every conversation in the agent pod, and what it is doing.',
        description: [
          'Written by this process from agents-api\'s list (its change stream, the hook\'s doorbell and',
          'a read every minute), not by a browser. So this is also the answer to "what finished while',
          'nothing was open". A conversation that has ended is `gone`, kept six hours.',
          '',
          '`stops` and `asks` are how many times each conversation has ended a turn and asked for',
          'something, ever. Store them, compare them, and you know how many you missed. They say how',
          'many and never what; for that, read /conversations/{id}/events.',
          '',
          '`cost` is what each conversation\'s session has cost so far in US dollars, as its status',
          'line last said or its transcript last recorded; null when neither has.',
          '',
          '`stale: true` means the loop has stopped and the states are history. `ok: false` means the',
          'last listing failed - agents-api did not answer, or had no list - so every state is as the',
          'listing before it left them: old rather than wrong, and `watchedAt` says how old.',
        ].join('\n'),
        parameters: [
          { name: 'workspace', in: 'query', schema: { type: 'string' }, description: 'Only that workspace\'s conversations.' },
          { name: 'state', in: 'query', schema: { type: 'string' }, description: 'Comma separated: working, input, idle, finished, none, gone.' },
        ],
        responses: { 200: { description: 'The conversations, newest change first, and the watcher\'s own freshness.' } },
      },
      post: {
        operationId: 'createConversation',
        summary:     'Make a conversation: a workspace\'s, or the drawer\'s.',
        description: [
          'agents-api allocates the id (`p-<workspace>-<n>`, or `agent-<n>` with no `workspace`) and writes',
          'the title. Every field is optional: `workspace`, `title`, `from` (where it was started: a label,',
          'or `{ path, line, label }`, which the id carries), `context` (given to the agent with the first',
          'thing said, and not drawn by the chat), `prompt` (queued for its pane to open with), `cli`',
          '(`claude` or `agy`, for its pane), `model`, `effort` and `mode` (what that CLI starts with, every',
          'time its pane starts; each not named is GET /me/agent-defaults\' for the CLI, and \'\' the CLI\'s own),',
          '`by` (`panel` or `api`: whether the drawer lists it), `private` (one of the caller\'s private workspaces,',
          'GET /me/private-workspaces: the id is `h-<name>-<n>`, and its pane runs in their own pod, in its tree),',
          '`machineWorkspace` (one of the caller\'s machine workspaces, GET /me/machines: the id is `m-<name>-<n>`, and it',
          'works on the machine, in the workspace\'s folder; neither `workspace` nor `private` beside it), `machineAgent`',
          '(with it: `workbench`, claude\'s default, is Workbench\'s own Claude, whose commands and files are the machine\'s;',
          '`machine`, agy\'s default, is the CLI the machine itself has and is signed in to), `start`',
          '(start its pane detached now) and `prepare` (with `start`: start a stopped workspace and prepare',
          'it if its pod is up, never waiting for the pod; `prepared` says whether it was).',
          '',
          'Its runtime is its owner\'s Structured chat setting: `stream-json` (claude) or `acp` (agy), or `tmux` when they',
          'opted out, written beside it as it is made. `adapter: "tmux"` asks for a terminal whatever the setting, for a',
          'conversation driven by keys (the sign-in\'s); any other value is a 400.',
          '',
          'One refused its context or its message is ended again, so asking again makes one conversation.',
          'One whose start agents-api cannot take yet (its restart held for running replies: the 503 with `notYet`) is',
          'ended again too, and the 503 is the answer. One whose pane did not start otherwise is kept, and the 502 says so.',
          'Unlike POST /workspaces this routes nothing by title: it always makes a new conversation.',
        ].join('\n'),
        responses:   {
          200: { description: '`{ id, title, workspace, cli, model, effort, mode, adapter, started, prepared?, queued? }`; `adapter` is the runtime its start ran when it was started, else the one the agent pod wrote for it (\'\' when it wrote none), with `fallback` when that start fell back to the terminal; and `queued` all that is waiting for its pane.' },
          400: { description: 'A field that is not what it should be.' },
          403: { description: 'A workspace\'s pod asked for a machine workspace\'s chat, or a private or machine workspace was asked for by nobody\'s caller.' },
          404: { description: 'The caller has no private workspace, or machine workspace, of that name.' },
          409: { description: 'The workspace is being deleted, or the machine workspace\'s machine has been removed.' },
          502: { description: 'It was made, but its pane did not start.' },
          503: { description: 'agents-api could not be reached; see /system/agents-api.' },
        },
      },
    },
    '/agents/conversations': {
      get: {
        operationId: 'readAgentConversations',
        summary:     'Every conversation as agents-api computes it: who it is and what it is doing.',
        description: [
          'agents-api\'s `/conversations`, passed through with its `version`. One entry per',
          'conversation directory in the agent pod: `id`, `kind`, `workspace`, `title` (a rename,',
          'else claude\'s own title, else the id\'s label), `cli`, `born` (when the directory was',
          'made: a reused id has a new one), `state` (working, input, idle, finished, none, or \'\'',
          'when nothing believable has been seen yet), `cost` (US dollars its session has cost, or',
          'null) and `rev`, which moves when the state, title, cost or `born` does - plus the facts',
          'the state came from (`alive`, `resting`, `wroteAgo`, `event`,',
          '`notification`, `at`, ...). `orphans` are hook state files whose conversation has ended.',
          '`ok: false` means the list is the last one there was, not the truth; `rev` is the list\'s.',
          'A 503 says why agents-api could not be read; see /system/agents-api.',
        ].join('\n'),
        parameters: [{ name: 'workspace', in: 'query', schema: { type: 'string' }, description: 'Only that workspace\'s conversations.' }],
        responses:  { 200: { description: '{ version, ok, at, age, rev, podStartedAt, service, conversations, orphans }' }, 503: { description: 'agents-api could not be read.' } },
      },
    },
    '/agents-api/{route}': {
      parameters: [{
        name: 'route', in: 'path', required: true, schema: { type: 'string', enum: [...AGENTS_API_PASS_READS, ...AGENTS_API_PASS_STREAMS].map((r) => r.slice(1)) }, description: 'The agents-api route: a read the page makes, or `stream`.',
      }],
      get: {
        operationId: 'readAgentsApiPassThrough',
        summary:     'One of the agent pod\'s reads, passed through to agents-api as it answered it.',
        description: [
          'What the page reads of the agent pod: the conversations\' titles (`sessions`,',
          '`project-sessions?project=`), who started each (`origins`), a workspace\'s last report',
          '(`report?workdir=`), an open chat (`chat`, `earlier`) and what its menus offer (`options`,',
          '`thinking`, `commands`), and `stream?watch=`, the same reads pushed as they change',
          '(server-sent events, passed on as they arrive). The query string goes through unchanged.',
          '',
          'agents-api\'s status and body come back as they were, with its version in `X-State-Api`;',
          'read the version before the status. A 404 with a version is agents-api not serving that',
          'route; a 404 without one is a route this does not pass through, and a 502 without one',
          'is agents-api not answering (see /system/agents-api). Read only, and the same audience as',
          'every other route here: it does not know who is asking (step C will).',
        ].join('\n'),
        responses: {
          200: { description: 'agents-api\'s answer: `{ version, ok, text, age, stale, error }`, or an event stream.' },
          404: { description: 'Not passed through (no version), or not served by agents-api (with one).' },
          502: { description: 'agents-api did not answer.' },
        },
      },
    },
    '/conversations/{id}/events': {
      parameters: [{
        name: 'id', in: 'path', required: true, schema: { type: 'string' }, description: '`agent-<n>` or `p-<workspace>-<n>`, either of which may carry where it was started: `p-<workspace>_<where>-<n>`.',
      }],
      get: {
        operationId: 'readConversationEvents',
        summary:     'One conversation\'s hook firings, newest first.',
        description: 'Read off the hook\'s own log in the agent pod\'s volume, which it already keeps and already trims. `mount: false` means this API cannot see that volume.',
        responses:   { 200: { description: 'The firings.' } },
      },
    },
    '/conversations/refresh': {
      post: {
        operationId: 'refreshConversations',
        summary:     'Run one listing now rather than waiting for the stream or the next read.',
        description: 'For a caller that has just started or ended a conversation and wants the snapshot after it: agents-api is asked for a list read after this request (its `/conversations/now`). One listing in flight at a time, however many callers press it.',
        responses:   { 200: { description: 'The snapshot, after the listing.' } },
      },
    },
    '/conversations/ring': {
      post: {
        operationId: 'ringConversations',
        summary:     'The claude hook\'s doorbell: start a listing and answer at once.',
        description: 'Rung by the hook when a turn starts and when one settles, not waited for: the hook runs inside the turn, and claude waits for it on UserPromptSubmit before the turn begins. With `?id=<conversation>` agents-api reads that one conversation after the ring (its `/conversations/one`) and dev-api folds it in; without, the same whole listing as /conversations/refresh.',
        parameters:  [{
          name: 'id', in: 'query', required: false, schema: { type: 'string' }, description: 'The conversation the hook fired for (its `MC_SESSION`).',
        }],
        responses:   { 200: { description: '`{ rung: true }`, before the listing has run.' } },
      },
    },
    '/conversations/{id}/queue': {
      parameters: [{
        name: 'id', in: 'path', required: true, schema: { type: 'string' }, description: '`agent-<n>` or `p-<workspace>-<n>`, either of which may carry where it was started: `p-<workspace>_<where>-<n>`.',
      }],
      post: {
        operationId: 'queueConversationMessage',
        summary:     'Queue `{ text }` for its pane to open with, after whatever is already waiting.',
        description: 'Appended under the queue\'s lock with a line between messages, so a second message sent before the pane starts is said after the first rather than instead of it. The pane reads them all as its first prompt when it starts; a pane already running does not read the queue (type into it instead).',
        responses:   { 200: { description: '`{ id, queued }`: all that is waiting now. `line` and `note` too when it was sent from inside the cluster to a conversation that waits for room, where words it was sent before are kept once.' }, 400: { description: 'No text.' }, 409: { description: 'There is no such conversation.' } },
      },
      delete: {
        operationId: 'unqueueConversationMessage',
        summary:     'Take `{ text }` back out of its queue, and only that: it was typed in instead. With no text, everything waiting goes.',
        responses:   { 200: { description: '`{ id, unqueued: true }`' } },
      },
    },
    '/conversations/{id}/context': {
      parameters: [{
        name: 'id', in: 'path', required: true, schema: { type: 'string' }, description: '`agent-<n>` or `p-<workspace>-<n>`, either of which may carry where it was started: `p-<workspace>_<where>-<n>`.',
      }],
      post: {
        operationId: 'stageConversationContext',
        summary:     'Give it `{ text }` as context with the next thing said; the agent reads it and the chat does not draw it.',
        responses:   { 200: { description: '`{ id, staged: true }`' }, 400: { description: 'No text.' }, 409: { description: 'There is no such conversation.' } },
      },
    },
    '/conversations/{id}/start': {
      parameters: [{
        name: 'id', in: 'path', required: true, schema: { type: 'string' }, description: '`agent-<n>` or `p-<workspace>-<n>`, either of which may carry where it was started: `p-<workspace>_<where>-<n>`.',
      }],
      post: {
        operationId: 'startConversationPane',
        summary:     'Start its pane detached, so its agent runs (and reads what is queued) with nobody attached.',
        description: '`{ cli }` (`claude` or `agy`) for a conversation that has never run; otherwise its pane\'s own record says. A workspace\'s pane runs in the workspace\'s checkout with its commands tunnelled into the workspace\'s pod. One that has never run may have to wait for room (`room`, as for `/workspaces/{name}/running`): `{ id, started: false, line }`. `text` with `messageId` is queued for it first, once per id; for one that has run nothing is queued, and `taken` says whether that id went with its start. One that rests is started at once for a person at a page; asked from inside the cluster (another chat, an automation, a hook) while this Rancher is full, it waits in line too.',
        responses:   { 200: { description: '`{ id, started: true, adapter?, fallback?, taken? }`: `adapter` is what agents-api started (`tmux`, `stream-json` or `acp`), absent from one too old to say; `fallback` when a structured start fell back to the terminal.' }, 400: { description: 'Not a CLI.' }, 502: { description: 'The pane did not start.' }, 503: { description: 'The agent pod is still installing the pane\'s tools (GET /system/agent-tools says how far): start it again when that is done.' } },
      },
    },
    '/conversations/{id}/rest': {
      parameters: [{
        name: 'id', in: 'path', required: true, schema: { type: 'string' }, description: '`agent-<n>` or `p-<workspace>-<n>`, either of which may carry where it was started: `p-<workspace>_<where>-<n>`.',
      }],
      post: {
        operationId: 'restConversation',
        summary:     'Stop its agent and keep the conversation, as an idle one is rested: the listing says `resting`, and the next start or message resumes it.',
        responses:   { 200: { description: '`{ id, resting: true }`' }, 409: { description: 'There is no such conversation.' } },
      },
    },
    '/conversations/{id}/fork': {
      parameters: [{
        name: 'id', in: 'path', required: true, schema: { type: 'string' }, description: '`agent-<n>` or `p-<workspace>-<n>`, either of which may carry where it was started: `p-<workspace>_<where>-<n>`.',
      }],
      post: {
        operationId: 'forkConversation',
        summary:     'Fork it: a new conversation beside it that opens with its history, its pane started.',
        description: 'Made in the same workspace (or the drawer), its transcript copied under a new id in the agent pod, then its pane started on the CLI the original is held with. `{ title, cli, by }` are optional. A conversation that has said nothing yet has no history to fork (409), and the conversation made for a fork that failed is ended again. A pane start agents-api cannot take yet (a restart held for running replies), after the transcript was copied, keeps the fork: it is answered `started: false` and `startsLater: { note, held? }` (`held` the hold\'s `{ busy, until }`, only for a hold), and started as soon as it can be.',
        responses:   {
          200: { description: '`{ id, title, source, workspace, cli, started?, startsLater? }`: the fork.' },
          409: { description: 'Nothing to fork: it has not said anything yet, or its transcript is gone.' },
          502: { description: 'The fork has the history, but its pane did not start.' },
        },
      },
    },
    '/conversations/{id}/screen': {
      parameters: [{
        name: 'id', in: 'path', required: true, schema: { type: 'string' }, description: '`agent-<n>` or `p-<workspace>-<n>`, either of which may carry where it was started: `p-<workspace>_<where>-<n>`.',
      }],
      get: {
        operationId: 'readConversationScreen',
        summary:     'What its pane shows now, as printable text: the last `?lines=` lines (4 to 400, 60 by default).',
        description: 'Read off tmux in the agent pod by agents-api. `running: false` is a conversation with no pane, which shows nothing.',
        responses:   { 200: { description: '`{ id, running, text }`' }, 502: { description: 'The pane could not be read.' } },
      },
    },
    '/conversations/{id}/type': {
      parameters: [{
        name: 'id', in: 'path', required: true, schema: { type: 'string' }, description: '`agent-<n>` or `p-<workspace>-<n>`, either of which may carry where it was started: `p-<workspace>_<where>-<n>`.',
      }],
      post: {
        operationId: 'typeIntoConversation',
        summary:     'Type `{ text }` into its running pane and enter it, as a person at the terminal would.',
        description: [
          'Pasted and entered by agents-api, which checks that it was taken. `said` is `SENT` when it was;',
          'otherwise why not, and nothing was entered: `NOAGENT` (the pane is at a shell, not the agent),',
          '`NOPANE` (not running: start it, or queue the message), `NOBUFFER`, `STUCK` (sitting in its',
          'prompt box unsent) or `NOTTYPED` (never taken). Nothing is read first: a conversation waiting on',
          'an answer takes this as its answer.',
          '',
          'A person\'s message starts a resting agent at once. One from inside the cluster (another chat, an automation, a',
          'hook) waits while this Rancher is full: `said` is then `WAITS`, with its place as `line` and a `note` in words. It is',
          'kept and delivered by itself when the agent starts, in the order it came: do not send it again.',
        ].join('\n'),
        responses:   { 200: { description: '`{ id, said, line?, note? }`' }, 400: { description: 'No text.' }, 503: { description: 'agents-api could not be reached.' } },
      },
    },
    '/conversations/{id}/keys': {
      parameters: [{
        name: 'id', in: 'path', required: true, schema: { type: 'string' }, description: '`agent-<n>` or `p-<workspace>-<n>`, either of which may carry where it was started: `p-<workspace>_<where>-<n>`.',
      }],
      post: {
        operationId: 'pressConversationKeys',
        summary:     'Press `{ keys }` in its pane: names tmux knows (`Escape`, `Enter`, `Left`) or literal strings, up to 16; `literal: true` types each as text.',
        responses:   { 200: { description: '`{ id, sent }`' }, 400: { description: 'Not a list of keys.' }, 409: { description: 'It has no pane running.' } },
      },
    },
    '/conversations/{id}/image': {
      parameters: [{
        name: 'id', in: 'path', required: true, schema: { type: 'string' }, description: '`agent-<n>` or `p-<workspace>-<n>`, either of which may carry where it was started: `p-<workspace>_<where>-<n>`.',
      }],
      post: {
        operationId: 'attachConversationImage',
        summary:     'Write an image where its pane can attach it: the body is the image\'s bytes, `?name=` its file name.',
        description: 'Up to 1,000,000 bytes, as `application/octet-stream`: the page reaches this through Rancher\'s proxy, which refuses a body over 1 MiB. Written as `.images/<id>/<name>` in the agent pod, which ending the conversation removes; `path` is that file as the pane names it, to put in the message. `name` is a file name with an extension and no directory.',
        parameters:  [{
          name: 'name', in: 'query', required: true, schema: { type: 'string' }, description: 'e.g. `2026-11-14T12-00-00-000Z.png`.',
        }],
        responses:   {
          200: { description: '`{ id, path, bytes }`' }, 400: { description: 'No bytes, or not a file name.' }, 409: { description: 'There is no such conversation.' }, 413: { description: 'Over 1,000,000 bytes.' },
        },
      },
    },
    '/conversations/{id}/read': {
      parameters: [{
        name: 'id', in: 'path', required: true, schema: { type: 'string' }, description: '`agent-<n>` or `p-<workspace>-<n>`, either of which may carry where it was started: `p-<workspace>_<where>-<n>`.',
      }],
      get: {
        operationId: 'readConversationPlace',
        summary:     'One of the chat\'s reads in its pane\'s place, as the pane\'s user: `?what=` screen, mcp, files, command, ready, models (`agy models`) or queued (what waits for its start).',
        description: [
          '`screen`: its pane as it is, the last 60 lines, box drawing and all. `mcp`: `claude mcp list` in its',
          'directory (seconds: it checks each server). `files`: its checkout\'s files, 4000 at most. `command`:',
          'the first 40 lines of a command\'s or skill\'s file, `&path=` as the commands read names it. `ready`:',
          'whether a pane just started can take a message, waiting up to `&wait=` seconds (30 at most), with `ready`.',
        ].join('\n'),
        parameters: [
          { name: 'what', in: 'query', required: true, schema: { type: 'string', enum: ['screen', 'mcp', 'files', 'command', 'ready', 'models'] } },
          { name: 'path', in: 'query', required: false, schema: { type: 'string' } },
          { name: 'wait', in: 'query', required: false, schema: { type: 'integer' } },
        ],
        responses: { 200: { description: '`{ id, what, text, ready? }`' }, 400: { description: 'Not one of the reads.' }, 502: { description: 'It could not be read.' } },
      },
    },
    '/conversations/{id}/thinking': {
      parameters: [{
        name: 'id', in: 'path', required: true, schema: { type: 'string' }, description: '`agent-<n>` or `p-<workspace>-<n>`, either of which may carry where it was started: `p-<workspace>_<where>-<n>`.',
      }],
      post: {
        operationId: 'setConversationThinking',
        summary:     'Whether claude thinks before answering, `{ on }`: the panes\' settings.json, which every conversation reads at its next turn.',
        responses:   { 200: { description: '`{ id, on }`' }, 400: { description: '`on` is not true or false.' } },
      },
    },
    '/conversations/{id}/terminal': {
      parameters: [{
        name: 'id', in: 'path', required: true, schema: { type: 'string' }, description: '`agent-<n>` or `p-<workspace>-<n>`, either of which may carry where it was started: `p-<workspace>_<where>-<n>`.',
      }],
      get: {
        operationId: 'openConversationTerminal',
        summary:     'Its terminal, on a websocket: the pane attached under a PTY in the agent pod, framed as the exec subresource frames a TTY.',
        description: [
          'Ask for subprotocol `base64.channel.k8s.io` (or `v4.channel.k8s.io`). Channel 0 is what is typed, 1 what is',
          'printed, 4 a resize as `{"Width":120,"Height":40}`, and 3 a Kubernetes Status when it ends: `Success`, or a',
          '`Failure` with the exit code in `details.causes`. Closing the socket ends the attached tmux client; the pane',
          'goes on. A refusal opens the socket, sends a `Failure` on channel 3 and closes with 4000 + the HTTP status',
          'agents-api refused with (4429 too many terminals, 4400 a bad ask, 4501 no PTY in the pod) or 4503 when it did',
          'not answer; a Status with `details.retryAfterSeconds` is one to ask again after (agents-api down, or not',
          'serving this yet). 1012 is agents-api restarting. A plain GET is a 426. Through the apiserver\'s service proxy',
          'an upgrade\'s query is dropped, so the query below goes in the path instead, base64url and unpadded, as',
          '`/conversations/{id}/terminal/<ask>`; the query is read when there is no such segment.',
        ].join('\n'),
        parameters: [
          {
            name: 'mode', in: 'query', required: false, schema: { type: 'string', enum: ['claude', 'agy', 'shell'] }, description: 'How the pane is attached: the agent (the default) or a plain shell.',
          },
          { name: 'cols', in: 'query', required: false, schema: { type: 'integer' }, description: 'The size to start at, 80x24 when not given; a resize changes it.' },
          { name: 'rows', in: 'query', required: false, schema: { type: 'integer' } },
        ],
        responses: { 101: { description: 'The socket.' }, 426: { description: 'Not asked as a websocket.' } },
      },
    },
    '/conversations/{id}/chat': {
      parameters: [{
        name: 'id', in: 'path', required: true, schema: { type: 'string' }, description: '`agent-<n>` or `p-<workspace>-<n>`, either of which may carry where it was started: `p-<workspace>_<where>-<n>`.',
      }],
      get: {
        operationId: 'followConversationChat',
        summary:     'Its chat, pushed on a websocket: the read `GET /agents-api/chat` answers, sent by agents-api whenever the transcript, the hook\'s state file or the pane changes.',
        description: [
          'JSON text frames. From the server: `{ kind: "read", n, text, off, soff, sub, asked }` (one read, `text`',
          'framed with the nonce `n` as `/agents-api/chat`\'s is, asked from `off` and, for the subagent `sub`, `soff`),',
          '`{ kind: "same", asked }`, `{ kind: "error", error, asked }`, `{ kind: "beat" }` (at least every 25 s), and',
          '`{ kind: "refused", status, error, retryAfterSeconds }` before a refusal\'s close. From the client: `{ ask, sub }`',
          'reads now, following `sub` (\'\' for the main conversation), and `{ ask, resync: { off, soff, sub } }` reads from',
          'those offsets; each is answered by a frame whose `asked` is at least its `ask`. Each read is from where the last',
          'one sent ended, and a client adds only a read whose `off` is where it is. A refusal opens the socket, sends',
          '`refused` and closes with 4000 + the HTTP status (4429 too many chats in the agent pod, 4400 a bad ask) or',
          '4503 when agents-api did not answer; 1012 is agents-api restarting. A plain GET is a 426. Through the',
          'apiserver\'s service proxy an upgrade\'s query is dropped, so the query below goes in the path instead,',
          'base64url and unpadded, as `/conversations/{id}/chat/<ask>`; the query is read when there is no such segment.',
        ].join('\n'),
        parameters: [
          { name: 'off', in: 'query', required: false, schema: { type: 'integer' }, description: 'Bytes of the transcript already held; 0 for the last megabyte.' },
          { name: 'soff', in: 'query', required: false, schema: { type: 'integer' }, description: 'The same, for the subagent followed.' },
          { name: 'sub', in: 'query', required: false, schema: { type: 'string' }, description: 'The subagent to follow, or none for the main conversation.' },
          { name: 'proj', in: 'query', required: true, schema: { type: 'string' }, description: 'claude\'s directory name for the working directory.' },
          { name: 'home', in: 'query', required: true, schema: { type: 'string' }, description: 'The pane\'s HOME.' },
          { name: 'cli', in: 'query', required: false, schema: { type: 'string', enum: ['claude', 'agy'] } },
        ],
        responses: { 101: { description: 'The socket.' }, 426: { description: 'Not asked as a websocket.' } },
      },
    },
    '/prefs/{owner}': {
      patch: {
        operationId: 'patchPrefs',
        summary:     'A person\'s preferences changed by key: {ops: [{op: set|delete|add|remove, path, value?}]}, applied to what is stored.',
        description: [
          'Since step 13 the page\'s one write of them. A path is a field (defaultRancher, cli, seenSince, trackedIssues) or a map\'s',
          '<field>.<key> (seen, focus.snoozed, focus.done); add and remove are a list\'s. Applied under the version read, again on a 409;',
          'the other fields and keys stay as stored. Published on the hub as /prefs/{owner}. The last writer ui-aggregator-api named is kept',
          'in the ConfigMap\'s dev.rancher.io/written-by annotation.',
        ].join('\n'),
        responses:   { 200: { description: '{prefs, tries}: the whole document as written, and the reads it took.' }, 400: { description: 'An operation this does not apply.' }, 409: { description: 'Moved under three writes in a row.' } },
      },
      get: {
        operationId: 'readPrefs',
        summary:     'A person\'s preferences as stored: {prefs}. Watchable on the hub, pushed by every PATCH.',
        responses:   { 200: { description: '{prefs}: {} when there are none.' } },
      },
    },
    /*
     * The GitHub store: one copy of every issue and pull request a workspace is about, or a page
     * has asked for lately, kept current by the repositories' event feeds and a clock read every
     * twenty seconds. Read these rather than GitHub: they are what every page is shown. Held by
     * external-services-api since step B1 and passed through here as it answers.
     */
    '/github/items': {
      get: {
        operationId: 'githubItems',
        summary:     'Every held issue and pull request, a line each.',
        description: [
          'A line per item: its state, title, checks, approvals and who is asked, and `workspaces`',
          '(the workspaces it is the work of), `watch` (the person\'s part in it) and `viewed`',
          '(a page asked for it lately). `rev` moves whenever any item does; each line\'s `rev` when',
          'that item does. Watchable: pushed the moment anything in it moves.',
        ].join('\n'),
        responses: { 200: { description: '{ rev, items: [{ key, repo, number, kind, rev, title, url, state, draft, ci, approved, reviewers, workspaces, watch, viewed, changedAt, checkedAt, error }] }' } },
      },
    },
    '/github/items/{owner}/{name}/{num}': {
      parameters: [
        { name: 'owner', in: 'path', required: true, schema: { type: 'string' } },
        { name: 'name', in: 'path', required: true, schema: { type: 'string' } },
        { name: 'num', in: 'path', required: true, schema: { type: 'integer' }, description: 'The issue or pull request number.' },
      ],
      get: {
        operationId: 'githubItem',
        summary:     'One issue or pull request, whole, from the store - read from GitHub first if it is not held.',
        description: [
          'A pull request\'s `detail` is { meta, commits, files, reviewComments, discussion, reviews } -',
          'the GitHub half of GET /my-work/pr/{num}. An issue\'s is { meta, comments, commentCount }.',
          'Asking keeps the item held, and current, for half an hour. Watchable: pushed as it moves.',
        ].join('\n'),
        responses: { 200: { description: '{ key, repo, number, kind, rev, checkedAt, changedAt, error, detail }' } },
      },
    },
    '/github/write': {
      post: {
        operationId: 'writeGithub',
        summary:     'A change to GitHub made here, and put on the store before any read: a review, a reply, a comment edited or removed, a merge, reviewers, a re-run.',
        description: [
          '`{method, path, body?, item?}` for one of the REST writes a page makes (GITHUB_WRITES in',
          'ext-api/github-store.mjs) - `item` {repo, number} names the pull request or issue when the path',
          'does not - or `{action: "mark-ready", item}`, or `{action: "set-issue-status", item, wanted?}`',
          '(since step B4b: an issue\'s board Status moved forward to the first of `wanted` its board offers,',
          'by default Working or In Progress; the answer is the status it ends up with, null for an issue on no',
          'such board, and 503 while external-services-api is older than version 4). GitHub\'s answer goes onto the item at once and',
          'is pushed to every page watching it; the write is held over reads that trail it, and the item',
          'is read again over the next half minute. Answers `{answer, item}`: GitHub\'s own answer and the',
          'item\'s revision. A refusal is GitHub\'s status and words.',
        ].join('\n'),
        responses: { 200: { description: '{answer, item: {key, rev, changed}}.' }, 403: { description: 'Not a write made here.' } },
      },
    },
    '/github/refresh': {
      post: {
        operationId: 'githubRefresh',
        summary:     'Read these items from GitHub now, and answer once they are read.',
        description: [
          'For whoever has just changed one on GitHub - posted a review, merged, asked a reviewer -',
          'so every page watching it hears the change now rather than on the next clock read. Body:',
          '`{"items": [{"repo": "owner/name", "number": 1}]}`, twenty at most.',
        ].join('\n'),
        responses: { 200: { description: '{ items: [{ key, rev, changed, error }] }' } },
      },
    },
    '/github/status': {
      get: {
        operationId: 'githubStoreStatus',
        summary:     'What the store\'s loops are doing: the clock, each event feed, reads waiting and failing, the rate limits.',
        responses:   { 200: { description: '{ running, rev, items, reading, waiting, failing, reads, changes, clock, feeds, revalidated, rate, recent }' } },
      },
    },
    /*
     * The three CI routes, described because the third one is new and the other two are what it
     * is reached through: an agent - or a card - that has a pull request number and nothing else
     * has to get from "it is red" to a check id to a job's log, and that is three calls in order.
     */
    '/my-work/pr/{num}/ci': {
      parameters: [{
        name: 'num', in: 'path', required: true, schema: { type: 'integer' }, description: 'The pull request number.',
      }, {
        name: 'repo', in: 'query', schema: { type: 'string' }, description: 'owner/name. Defaults to rancher/dashboard.',
      }],
      get: {
        operationId: 'ciFailures',
        summary:     'Every failing check on the head commit, with what each one said about itself.',
        description: [
          'Failures only: a passing check has nothing to report and forty of them said at length is',
          'noise. `id` is what the two routes below take. `jobId` is the Actions job behind the',
          'check where there is one, and a check with one has a log to read; a `status` context -',
          'posted by a bot rather than run as a job - has neither a job nor a log.',
        ].join('\n'),
        responses: { 200: { description: '{ pr, sha, checks: [{ id, kind, name, conclusion, url, title, summary, annotations, jobId }] }' } },
      },
    },
    '/my-work/pr/{num}/ci/{checkId}': {
      parameters: [{
        name: 'num', in: 'path', required: true, schema: { type: 'integer' }, description: 'The pull request number.',
      }, {
        name: 'checkId', in: 'path', required: true, schema: { type: 'integer' }, description: "A check run's id, as /ci lists it.",
      }, {
        name: 'repo', in: 'query', schema: { type: 'string' }, description: 'owner/name. Defaults to rancher/dashboard.',
      }],
      get: {
        operationId: 'ciFailureDetail',
        summary:     'What one failing check actually printed: its annotations, and the failure out of its log.',
        description: [
          'The log is not returned whole - a CI log is megabytes of installs and passes - but as the',
          'window around the first thing that looks like a failure. In `log`:',
          '',
          '  text      the window, timestamps and ANSI colour already stripped',
          '  at        where the window starts in the retained log, 1-based',
          '  hits      lines of `text`, 1-based, that look like the failure itself',
          '  lines     how long the whole retained log is, so `text` can be placed in it',
          '  matched   false where nothing looked like a failure and `text` is the last lines instead',
          '',
          '`annotations` is GitHub\'s own idea of where it broke - a path, a line and a message -',
          'with the "Process completed with exit code 1" rows dropped, and the failures sorted first.',
          'Null `log` means the check is not an Actions job, in which case `summary` is all there is, or that the',
          'log would not read, and then `logError` says why.',
        ].join('\n'),
        responses: { 200: { description: '{ pr, check, annotations, log, logError? }' } },
      },
    },
    '/my-work/pr/{num}/ci/{checkId}/log': {
      parameters: [{
        name: 'num', in: 'path', required: true, schema: { type: 'integer' }, description: 'The pull request number.',
      }, {
        name: 'checkId', in: 'path', required: true, schema: { type: 'integer' }, description: "A check run's id, as /ci lists it.",
      }, {
        name: 'repo', in: 'query', schema: { type: 'string' }, description: 'owner/name. Defaults to rancher/dashboard.',
      }],
      get: {
        operationId: 'ciFailureLog',
        summary:     "The whole of the job's log, cleaned and numbered the same way the excerpt is.",
        description: [
          'For reading past the excerpt. Up to a quarter of a megabyte - the *end* of the log, which',
          'is where a failure is - so ask for it when somebody is going to read it, not for every',
          'failing check on a page. The line numbers agree with the `at` and `hits` of the excerpt',
          'above, which is what lets a reader open this on the line they were already looking at.',
          '`truncated` says the job printed more than is kept, so line 1 is wherever the kept tail',
          'begins rather than the start of the job. `jobId` is null, and the text empty, for a check',
          'that is not an Actions job.',
        ].join('\n'),
        responses: { 200: { description: '{ pr, check, name, url, jobId, text, lines, hits, truncated }' }, 502: { description: 'The log would not read; the message says why.' } },
      },
    },
    /*
     * The rest of what is served, described because the spec is the contract and a route that
     * is not in it is a route an agent has to be told about by hand - which is the same as not
     * having it. The ones here are the least glamorous and the most called: the my-work routes
     * the harness's own review and fix skills run on, the skills and prompts an agent edits,
     * and the handful of reads a page opens with.
     */
    '/': {
      get: {
        operationId: 'health',
        summary:     'Whether this API is up, and the release it runs: `{ api: "ok", release }`.',
        description: '`release` is read off this process\'s own source mount at start, and is \'\' when the mount has moved on since then, so it never names a release the process does not run. The readiness probe reads the status only.',
        responses:   { 200: { description: 'Up.' } },
      },
    },
    '/whoami': {
      get: {
        operationId: 'whoami',
        summary:     'Who this service can tell is calling, and from what.',
        description: [
          'A diagnostic for the per-person credential store. `headers` names the identity-bearing',
          'headers that actually arrived and never their values; `authorization` says only whether',
          'one was there. `resolved` is the username the apiserver returns for that bearer token,',
          'through SelfSubjectReview, or null when there was nothing to resolve - which is what a',
          'request through the plain Service proxy looks like, because the proxy authenticates the',
          'caller to the apiserver and then opens its own connection to this service.',
          '`caller` is who this service believes is calling, taken from cluster state rather than from',
          'the request: the connection\'s source address resolves to a pod, the pod to a namespace, the',
          'namespace to a workspace, and the workspace\'s Installation carries the person who made it.',
          'It is empty for the browser, whose calls arrive from the apiserver\'s own proxy.',
          '`stores` lists the per-person secret stores that exist.',
        ].join('\n'),
        responses: { 200: { description: '{ headers, authorization, resolved, caller, from, stores }' } },
      },
    },
    '/openapi.json': {
      get: {
        operationId: 'spec',
        summary:     'This document.',
        responses:   { 200: { description: 'The OpenAPI document.' } },
      },
    },
    '/templates': {
      get: {
        operationId: 'listTemplates',
        summary:     'The Apps a workspace can be made from.',
        responses:   { 200: { description: '{ templates }' } },
      },
    },
    '/conversations/{id}': {
      parameters: [{
        name: 'id', in: 'path', required: true, schema: { type: 'string' }, description: "A conversation's id: `agent-<n>`, or `p-<workspace>-<n>`; either may carry where it was started, as `_<where>` before the ordinal.",
      }],
      get: {
        operationId: 'conversation',
        summary:     'One conversation: what it is doing, what it last said, and what it is waiting on.',
        responses:   { 200: { description: 'The conversation.' }, 404: { description: 'No conversation of that id.' } },
      },
      patch: {
        operationId: 'renameConversation',
        summary:     'Rename it: `{ title }`, kept beside it in the agent pod; \'\' takes the name off.',
        responses:   { 200: { description: '`{ id, title }`' }, 400: { description: 'Not a title.' }, 409: { description: 'There is no such conversation.' } },
      },
      delete: {
        operationId: 'endConversation',
        summary:     'End it: its pane, its directory and anything waiting for it. Its transcript is kept.',
        responses:   { 200: { description: '`{ id, ended: true }`' }, 409: { description: 'There is no such conversation.' } },
      },
    },
    '/agent-seed': {
      get: {
        operationId: 'agentSeed',
        summary:     'The files a workspace is laid out from.',
        responses:   { 200: { description: 'The seed, path to contents.' } },
      },
    },
    '/agent-seed/version': {
      get: {
        operationId: 'agentSeedVersion',
        summary:     "The seed's version, which moves when any skill or script is saved.",
        description: 'Cheap enough to poll: it is how a workspace knows its copies are stale.',
        responses:   { 200: { description: '{ version }' } },
      },
    },
    '/agent-seed/skills': {
      get: {
        operationId: 'agentSeedSkills',
        summary:     'The skills the agent pod lays out: what shipped, then the cluster\'s overrides, then its person\'s own.',
        description: 'One object of paths under `~/.claude/` (`skills/<name>/<file>`) to their text. Only the agent pod reads it: a workspace\'s pod gets 403.',
        responses:   { 200: { description: 'Path to text.' }, 403: { description: 'Not the agent pod.' } },
      },
    },
    '/agent-seed/rollout': {
      get: {
        operationId: 'agentSeedRollout',
        summary:     'Where laying the last seed that moved out in every running workspace has got to.',
        description: 'dev-api prepares each running workspace once when the seed\'s version moves (a skill saved here, or a commit to the skills repository). Answers `{ rolled, running, version, current, total, done, failed, startedAt, endedAt }`: `rolled` is the version last laid out everywhere, `version` the one being laid out while `running`. Watchable.',
        responses:   { 200: { description: 'The rollout.' } },
      },
    },
    '/skills/{name}': {
      parameters: [{
        name: 'name', in: 'path', required: true, schema: { type: 'string' },
      }, {
        name: 'path', in: 'query', schema: { type: 'string' }, description: "A file of the skill; defaults to SKILL.md.",
      }],
      get: {
        operationId: 'readSkill',
        summary:     'One skill as it stands, override included.',
        responses:   { 200: { description: 'The skill.' }, 404: { description: 'No skill of that name.' } },
      },
      put: {
        operationId: 'saveSkill',
        summary:     'Save an override for one skill.',
        description: 'The seed is not edited; an override is stored beside it and wins. The answer carries the new seed version, which is what tells every workspace to take a fresh copy.',
        responses:   { 200: { description: '{ ok, version }' }, 400: { description: 'Not a skill name, or not a file of a skill.' } },
      },
    },
    '/skills/{name}/reset': {
      parameters: [{
        name: 'name', in: 'path', required: true, schema: { type: 'string' },
      }],
      post: {
        operationId: 'resetSkill',
        summary:     'Drop the override and go back to the seed\'s own copy.',
        description: 'Takes `{ path }` for one file of the skill, defaulting to SKILL.md.',
        responses:   { 200: { description: '{ ok, version }' }, 400: { description: 'Not a skill name, or not a file of a skill.' } },
      },
    },
    '/prompts/{name}': {
      parameters: [{
        name: 'name', in: 'path', required: true, schema: { type: 'string' },
      }],
      put: {
        operationId: 'savePrompt',
        summary:     'Override one prompt template.',
        description: 'Takes `{ template }`. An empty one is refused rather than stored, because a prompt that is there and empty reads as a prompt that was meant to be empty.',
        responses:   { 200: { description: '{ ok }' }, 400: { description: 'The prompt is empty.' } },
      },
      delete: {
        operationId: 'dropPrompt',
        summary:     "Remove the override, leaving the built-in prompt.",
        responses:   { 200: { description: '{ ok }' } },
      },
    },
    '/agents/{name}/trigger': {
      parameters: [{
        name: 'name', in: 'path', required: true, schema: { type: 'string' },
      }],
      post: {
        operationId: 'triggerAgent',
        summary:     'Start a run of an automation.',
        description: 'An automation\'s "On an API call" trigger. The run starts at once, here; `note` rides along into its record.',
        responses:   { 200: { description: 'The run as recorded.' } },
      },
    },
    '/automations/events': {
      get: {
        operationId: 'automationEvents',
        summary:     'The events log, newest first: workspace stage changes and the assigned GitHub issues and PRs.',
        description: 'Each event has source, name, at, subject, title, url, actor, workspace and `matches` - what every automation that listens to it did with it: `run` (with `runId`), `blocked` (with the constraint that was false), `error`, `disabled`, `muted` or `throttled`. `?limit=` (default 300), `?full=1` adds each payload. Also the mutes, how each source is doing, and `names`: by source, every event name it can send, with any name recorded that the list lacks.',
        responses:   { 200: { description: '{ events, total, mutes, names, sources }' } },
      },
    },
    '/automations/events/shadow': {
      get: {
        operationId: 'automationEventsShadow',
        summary:     'The events shadow (refactor step B4c): the GitHub events the store\'s own changes say happened, made beside the poll\'s and never put to an automation, compared with the poll\'s.',
        description: 'Events are paired by name and subject within `?tolerance=` seconds (900) of when each side saw its change; `?hours=` (24, at most 336) or `?since=` sets the window, which never starts before the shadow\'s baseline. `report`: `totals` (poll, shadow, matched, onlyPoll, expected - those the rules leave on the poll - and onlyShadow), `latency` in seconds (the shadow\'s less the poll\'s; negative is the shadow first), `byName`, `facts` (the payload fields automations read, compared on each pair) and the newest unmatched of each side. `shadow`: its baseline, items, counters and what it is waiting for; `rules`: per event whether the store makes all of it or part, and what it cannot see. `?events=n` adds the newest n shadow events.',
        parameters:  [
          { name: 'hours', in: 'query', schema: { type: 'integer' } }, { name: 'since', in: 'query', schema: { type: 'string' } },
          { name: 'tolerance', in: 'query', schema: { type: 'integer' } }, { name: 'events', in: 'query', schema: { type: 'integer' } },
        ],
        responses:   { 200: { description: '{ shadow, rules, report, events }' } },
      },
    },
    '/automations/events/{eventId}': {
      parameters: [{
        name: 'eventId', in: 'path', required: true, schema: { type: 'string' },
      }],
      get: {
        operationId: 'automationEvent',
        summary:     'One event, with its payload.',
        responses:   { 200: { description: '{ event }' }, 404: { description: 'No longer in the log.' } },
      },
    },
    '/automations/events/poll': {
      post: {
        operationId: 'pollAutomationEvents',
        summary:     'Read the assigned GitHub issues and PRs now rather than at the end of the three minutes.',
        responses:   { 200: { description: '{ polled, github }' } },
      },
    },
    '/vpn': {
      get: {
        operationId: 'vpnStatus',
        summary:     'The shared VPN into a lab (the person\'s profile: VPN_REMOTE and the routes its server pushes), on the node\'s routes so every pod reaches the lab while it is up: phase (connected, connecting, need-login, failed, down, starting, off), since, the asks waiting for a login, and whether the secret store holds what a login needs.',
        responses:   { 200: { description: '{ phase, note, since, configured, missing, asks }' } },
      },
    },
    '/vpn/request': {
      post: {
        operationId: 'vpnRequest',
        summary:     'Ask for the VPN: { reason }. Up: { connected: true } - the lab is reachable from every pod, nothing to configure. Down: the person is asked to log in on the dashboard and this answers { connected: false, waiting: true }; ?wait=<seconds, up to 600> holds the answer until they have.',
        responses:   { 200: { description: '{ connected, waiting, note }' } },
      },
    },
    '/vpn/login': {
      post: {
        operationId: 'vpnLogin',
        summary:     'The person\'s login: { otp }. The server, username, password and profile come from their secret store (VPN_REMOTE, VPN_USERNAME, VPN_PASSWORD, VPN_CA, VPN_TLS_AUTH). Answers the VPN\'s state once it settles.',
        responses:   { 200: { description: '{ phase, note, since }' } },
      },
    },
    '/vpn/logout': {
      post: { operationId: 'vpnLogout', summary: 'End the VPN session now.', responses: { 200: { description: '{ phase }' } } },
    },
    '/secrets/asks': {
      get:  { operationId: 'credentialAsks', summary: 'Integrations something found unset, for the person\'s Workbench page to prompt for once: { asks: [{ service, owner, reason, from, at }] }, each kept a day. owner is whose workspace asked, \'\' for a call nobody can place, which is kept all the same while Workbench has one person.', responses: { 200: { description: 'The asks.' } } },
      post: { operationId: 'credentialAsk', summary: 'Ask the person for an integration\'s token, as an agent that needs it (a design review needing Figma): body { service: confluence|figma|jira|vpn, reason?, from? }. Their Workbench page opens that integration\'s prompt.', responses: { 200: { description: '{ asked, note }' }, 400: { description: 'An unknown service.' } } },
    },
    '/github/signin': {
      get: { operationId: 'githubSigninStatus', summary: 'Whether the shared browser is signed in to GitHub, as whom, and who is waiting for it to be: { signedIn, login, reachable, resting, detail, asks: [{ who, reason, at }] }. `resting` is true of a browser that is stopped until somebody starts it. Signed in, the asks are cleared.', responses: { 200: { description: 'The sign-in and its asks.' } } },
    },
    '/github/signin/request': {
      post: { operationId: 'githubSigninRequest', summary: 'Ask the person to sign the shared browser in to GitHub, as an agent whose evidence cannot be uploaded: every Workbench page shows them a prompt. Body { reason?, from? }; ?wait= up to 600 seconds for it.', responses: { 200: { description: '{ signedIn, waiting?, note }' } } },
    },
    '/github/signin/dismiss': {
      post: { operationId: 'githubSigninDismiss', summary: 'Not now: the sign-in prompt goes until something asks again.', responses: { 200: { description: '{ dismissed }' } } },
    },
    '/github/signin/login': {
      post: { operationId: 'githubSigninLogin', summary: 'Sign the shared browser in to GitHub: body { login, password }, typed into GitHub\'s own form in a context of its own and never kept. Answers { state: done, user } | { state: otp, kind: app|sms|device, id } | { state: mobile, number, id } | { state: error, error }.', responses: { 200: { description: 'Where the sign-in stands.' } } },
    },
    '/github/signin/otp': {
      post: { operationId: 'githubSigninOtp', summary: 'The one-time code for the sign-in started with /github/signin/login: body { id, code }. No code asks how a GitHub Mobile approval stands. A sign-in GitHub accepted is copied into the shared browser and every workspace\'s context, and the asks are cleared.', responses: { 200: { description: 'Where the sign-in stands, as /github/signin/login answers.' } } },
    },
    '/github/signin/cancel': {
      post: { operationId: 'githubSigninCancel', summary: 'Throw away the sign-in being made.', responses: { 200: { description: '{ state: cancelled }' } } },
    },
    '/github/project-view': {
      get: { operationId: 'githubProjectView', summary: 'A GitHub project view\'s name and filter, ?url=<its link>, for the Workbench\'s saved views: { name, filter, project: { title, url } }.', responses: { 200: { description: 'The view.' }, 400: { description: 'Not a project view\'s link.' } } },
    },
    '/github/signin/signout': {
      post: { operationId: 'githubSigninSignout', summary: 'Sign the shared browser out of github.com for everyone on this Rancher: its session cookies are dropped. GitHub\'s own session list keeps it until it is ended there.', responses: { 200: { description: '{ signedOut, cookies }' } } },
    },
    '/connections/check': {
      post: { operationId: 'connectionCheck', summary: 'Check a credential with its provider before the page saves it, from the cluster (external-services-api, version 6): body { id, value, base, username }, id one of github, jira, confluence, figma, registry, jira-address, confluence-address. Answers { state: ok|refused|forbidden|expired|unreachable|not-found, identity, version, host, expiresAt }, never the value or the provider\'s words.', responses: { 200: { description: 'What the check meant.' } } },
    },
    '/browser/contexts': {
      get: { operationId: 'browserContexts', summary: 'The shared browser\'s contexts: each workspace\'s { workspace, id, created, used, live, closes, tabs: [{ id, title, url }] }, the contexts nobody filed (others), and the default context\'s tabs (shared). An idle workspace\'s context is closed with its tabs.', responses: { 200: { description: '{ reachable, resting, idleMs, contexts, others, shared }' } } },
    },
    '/browser/contexts/{workspace}': {
      post: { operationId: 'browserContextFor', summary: 'The workspace\'s own context in the shared browser, made if it has none, with the person\'s GitHub session copied in: what a browser script drives instead of the default context. A workspace may ask only for its own.', responses: { 200: { description: '{ workspace, id, created, used, made, github }' } } },
      delete: { operationId: 'browserContextClose', summary: 'Close the workspace\'s context and every tab in it.', responses: { 200: { description: '{ closed }' } } },
    },
    '/browser/contexts/{workspace}/{agent}': {
      post: { operationId: 'browserAgentContextFor', summary: 'One agent\'s own context inside its workspace\'s, by the label it drives the page under (`BROWSER_AGENT`, browser-lease.sh\'s `<who>`): made, if it has none, with the workspace context\'s cookies, so it is signed in as that is. The passes of a review drive the page at once rather than taking turns.', responses: { 200: { description: '{ workspace, agent, id, created, used, made, github }' } } },
      delete: { operationId: 'browserAgentContextClose', summary: 'Close an agent\'s context and every tab in it.', responses: { 200: { description: '{ closed }' } } },
    },
    '/browser/tabs/{targetId}': {
      delete: { operationId: 'browserTabClose', summary: 'Close one tab of the caller\'s own GitHub browser.', responses: { 200: { description: '{ closed }' }, 403: { description: 'Tab is not in the caller\'s browser.' } } },
    },
    '/browser/cdp/{path}': {
      get:    { operationId: 'browserCdpGet', summary: 'Proof-checked HTTP/WebSocket CDP relay to the caller\'s own GitHub browser pod.', responses: { 200: { description: 'Proxied CDP response.' }, 403: { description: 'Proven caller required.' } } },
      put:    { operationId: 'browserCdpPut', summary: 'Proof-checked CDP PUT relay (e.g. `/json/new`) to the caller\'s own GitHub browser pod.', responses: { 200: { description: 'Proxied CDP response.' }, 403: { description: 'Proven caller required.' } } },
      post:   { operationId: 'browserCdpPost', summary: 'Proof-checked CDP POST relay to the caller\'s own GitHub browser pod.', responses: { 200: { description: 'Proxied CDP response.' }, 403: { description: 'Proven caller required.' } } },
      delete: { operationId: 'browserCdpDelete', summary: 'Proof-checked CDP DELETE relay to the caller\'s own GitHub browser pod.', responses: { 200: { description: 'Proxied CDP response.' }, 403: { description: 'Proven caller required.' } } },
    },
    '/vpn/dismiss': {
      post: { operationId: 'vpnDismiss', summary: 'Not now: the login prompt stays down until something asks again.', responses: { 200: { description: '{ dismissed }' } } },
    },
    '/automations/team': {
      get: {
        operationId: 'automationTeam',
        summary:     'The GitHub logins of the person\'s team. Every script run has them in $TEAM, space-separated: the review and feedback scripts start the agent only for these, and otherwise make the workspace and leave the rest.',
        responses:   { 200: { description: '{ team }' } },
      },
      put: {
        operationId: 'setAutomationTeam',
        summary:     'Replace the team: { team: [login] }. Empty is nobody set, which the scripts read as everyone.',
        responses:   { 200: { description: '{ team }' } },
      },
    },
    '/automations/mutes': {
      put: {
        operationId: 'setAutomationMutes',
        summary:     'The workspaces whose events are muted: still recorded, hidden by default, and they start no automation.',
        responses:   { 200: { description: '{ mutes }' } },
      },
    },
    '/automations/defs': {
      get: {
        operationId: 'automationDefinitions',
        summary:     'The automations\' definitions this service runs, `{defs}`, from its watch of their ConfigMaps.',
        description: 'Each is the `agent.json` of a `dev-agent-<name>` ConfigMap labelled `dev.rancher.io/kind=agent`, as saved by PUT /automations/{name}. Watchable on the event socket: pushed when one is saved or removed.',
        responses:   { 200: { description: '{ defs }' } },
      },
    },
    '/automations/status': {
      get: {
        operationId: 'automationStatus',
        summary:     'Every automation\'s recent runs, and the recent events that reached it without running it, with the reason.',
        responses:   { 200: { description: '{ runs, attempts }' } },
      },
    },
    '/automations/runs/{runId}': {
      parameters: [{
        name: 'runId', in: 'path', required: true, schema: { type: 'string' },
      }],
      get: {
        operationId: 'automationRun',
        summary:     'One run: its record, the tail of its output, and the prompt, script and event it was given.',
        responses:   { 200: { description: '{ run, output, size, truncated, prompt, script, event }' } },
      },
    },
    '/automations/runs/{runId}/stop': {
      parameters: [{
        name: 'runId', in: 'path', required: true, schema: { type: 'string' },
      }],
      post: {
        operationId: 'stopAutomationRun',
        summary:     'Stop a script that is running.',
        responses:   { 200: { description: '{ run }' }, 409: { description: 'Not a running script.' } },
      },
    },
    '/workspaces/status': {
      get: {
        operationId: 'workspaceStatuses',
        summary:     'Every workspace\'s status as dev-api derives it: stage, what it needs, title, links, the agent\'s state.',
        description: 'Derived here, with the same code the dashboard used (stage-derive.mjs), from the pull request - read from GitHub only when the events poll says it moved - the agent\'s state, the review\'s own comments and the checkout; a SURE bug\'s from its Jira ticket (jiraStageOf), read every five minutes. Writing the stage store when a stage changes is this service\'s alone (step 9), and a status says `manual` when its stage is held by hand. Each status carries `rev` (moves when it changes), `gen` (the Installation uid: a workspace made again under the same name is another) and `error` (why its last read failed). `at` is when the statuses last changed, `checkedAt` when they were last derived and by `holder`, and `error` why they are behind; a page shows "as of" then rather than deriving them itself. `stages` is the stored `{stage, round}` of each workspace that has no status (one deleted), from the process deriving.',
        responses:   { 200: { description: '{ at, checkedAt, holder, error, statuses, stages }' } },
      },
    },
    '/workspaces/{workspace}/status/refresh': {
      parameters: [{
        name: 'workspace', in: 'path', required: true, schema: { type: 'string' },
      }],
      post: {
        operationId: 'refreshWorkspaceStatus',
        summary:     'Read one workspace\'s pull request again now, for a page that has just changed it.',
        responses:   { 200: { description: '{ status, refreshed }' } },
      },
    },
    '/workspaces/{workspace}/address-feedback': {
      post: {
        operationId: 'addressFeedback',
        summary:     'Address the review feedback in a developer workspace: its "Address the feedback" button, for scripts. ?pr=<number>&repo=owner/name.',
        description: 'Sends the my-pr-address-feedback prompt (the edited one, if the prompt was edited) into the workspace\'s own conversation - the fix\'s, or the one named for the PR: typed in if its pane is up, queued and resumed if it stopped, or a new "Feedback on #N" when it has none. A conversation waiting on the person\'s answer is not typed into ({ skipped: true }). Refreshes the workspace\'s tokens first; its branch and skills are left as they are. note is one sentence on what happened.',
        responses:   { 200: { description: '{ workspace, pr, repo, conversation, started, resumed, skipped, note }' } },
      },
    },
    '/my-work/pr/{num}/review': {
      post: {
        operationId: 'reviewPullRequest',
        summary:     'Review a pull request: My Work\'s Review button, for scripts (the review automation is one). ?repo=owner/name; body { title } names a new workspace.',
        description: 'Makes the pr-<number> workspace if it is not there, prepares it, and starts the my-pr-full-review skill in its "Review #N" conversation. A review conversation that is open is left alone ({ already: true }). When only a dashboard can start it - a new workspace needs a Rancher token and none of yours works from here - it is queued for the next open dashboard ({ waiting: true }) rather than failed. note is one sentence on what happened.',
        responses:   { 200: { description: '{ pr, repo, workspace, conversation, created, already, waiting, note }' } },
      },
    },
    '/my-work/pr/{num}/review-again': {
      post: {
        operationId: 'reviewNewCommits',
        summary:     'Review the new commits on a pull request reviewed before: the workspace\'s "Review the new commits" button, for scripts. ?repo=owner/name&head=<sha>.',
        description: 'Sends the my-pr-review-new-commits prompt to the PR\'s review conversation if it is not open (resuming it), or to a new "Review #N: new commits" conversation beside an open one - never into an open one. Makes the review workspace if it has gone. Once per head commit: asking again for the same head answers { already: true } and where it went.',
        responses:   { 200: { description: '{ pr, repo, head, workspace, conversation, title, resumed, created, already }' } },
      },
    },
    '/strata/notes': {
      get: {
        operationId: 'strataNotes',
        summary:     'Every Strata note that is not deleted, newest first, each with its label ids and its content as HTML; ?format=markdown adds markdown.',
        responses:   { 200: { description: '[note]' } },
      },
      post: {
        operationId: 'strataCreateNote',
        summary:     'Make a note: { title, markdown } (or content as the editor\'s HTML), id optional - one that exists is overwritten. Each Markdown line is a paragraph; no headings or strikethrough.',
        responses:   { 200: { description: 'note' } },
      },
    },
    '/strata/notes/{noteId}': {
      get: { operationId: 'strataNote', summary: 'One note, deleted or not, with its `version`, a mark of its title and content. ?format=markdown adds its markdown.', responses: { 200: { description: 'note' } } },
      put: {
        operationId: 'strataUpdateNote',
        summary:     'Change a note\'s title, content (HTML) or markdown (replaces the whole text), sort_order, pinned or pin_order.',
        description: '`over`, the `version` the note was read at, writes only a note that still says that.',
        responses:   { 200: { description: 'note' }, 409: { description: 'The note is no longer at `over`; nothing was written.' } },
      },
      delete: { operationId: 'strataDeleteNote', summary: 'Delete a note; it keeps its labels and lines for a restore.', responses: { 200: { description: '{ id, deleted }' } } },
    },
    '/strata/notes/{noteId}/table-row': {
      put: {
        operationId: 'strataPutTableRow',
        summary:     'Write one row of a table in the note: { key, cells }, each cell inline Markdown by its heading.',
        description: [
          'For automations that keep a table in the person\'s notes. The table is the first whose header names',
          'every column of `cells` but `key` (any case); one with no `key` column gets it first. The row is the',
          'one whose `key` cell reads as `cells[key]` does, else the first empty row, else a new one at the end.',
          'Only the named cells are written; the rest of the note stays as it was.',
        ].join('\n'),
        responses: { 200: { description: '{ row: updated | filled | added, changed, note }' }, 400: { description: 'No `cells`, or no `key` among them.' }, 404: { description: 'No such note.' }, 409: { description: 'No table with those headings.' } },
      },
    },
    '/strata/notes/{noteId}/lines': {
      get: {
        operationId: 'strataNoteLines',
        summary:     'A note\'s lines as a line label names them: line_key, line_number, text, kind (paragraph, item, task-open, task-done, quote, code), depth, and the labels on each.',
        responses:   { 200: { description: '{ note_id, title, lines }' } },
      },
    },
    '/strata/notes/{noteId}/restore': {
      post: { operationId: 'strataRestoreNote', summary: 'Bring a deleted note back.', responses: { 200: { description: 'note' } } },
    },
    '/strata/notes/{noteId}/labels': {
      post: { operationId: 'strataAddNoteLabel', summary: 'Put a label ({ label_id }) on a note.', responses: { 200: { description: '{ note_id, label_id }' } } },
    },
    '/strata/notes/{noteId}/labels/{labelId}': {
      delete: { operationId: 'strataRemoveNoteLabel', summary: 'Take a label off a note.', responses: { 200: { description: '{ removed }' } } },
    },
    '/strata/notes/{noteId}/line-labels': {
      get: { operationId: 'strataLineLabels', summary: 'The labelled lines of one note.', responses: { 200: { description: '[lineLabel]' } } },
      post: {
        operationId: 'strataAddLineLabel',
        summary:     'Label one line of a note: { line_key (a child-index path such as p:0.2.1), label_id, line_text, line_number }.',
        responses:   { 200: { description: 'lineLabel' } },
      },
    },
    '/strata/notes/{noteId}/images': {
      post: {
        operationId: 'strataAddImage',
        summary:     'Keep a picture for a note: { filename, mimetype, data, thumbnail, width, height }, the bytes as base64. SVG is refused.',
        responses:   { 200: { description: '{ id, filename, width, height }' } },
      },
    },
    '/strata/labels': {
      get: { operationId: 'strataLabels', summary: 'Every label, by name.', responses: { 200: { description: '[label]' } } },
      post: { operationId: 'strataCreateLabel', summary: 'Make a label: { id?, name, color, parent_id }.', responses: { 200: { description: 'label' } } },
    },
    '/strata/labels/{labelId}': {
      put: { operationId: 'strataUpdateLabel', summary: 'Change a label\'s name, color, parent_id, pinned or pin_order.', responses: { 200: { description: 'label' } } },
      delete: { operationId: 'strataDeleteLabel', summary: 'Delete a label, its uses on notes and lines; its children lose their parent.', responses: { 200: { description: '{ id, deleted }' } } },
    },
    '/strata/labels/{labelId}/line-labels': {
      get: { operationId: 'strataLabelLines', summary: 'Every line given this label, on notes that are not deleted, with note_title.', responses: { 200: { description: '[lineLabel]' } } },
    },
    '/strata/line-labels/{lineLabelId}': {
      delete: { operationId: 'strataRemoveLineLabel', summary: 'Take a label off a line.', responses: { 200: { description: '{ removed }' } } },
    },
    '/strata/images/{imageId}': {
      get: { operationId: 'strataImage', summary: 'A picture\'s bytes.', responses: { 200: { description: 'the picture' } } },
      delete: { operationId: 'strataDeleteImage', summary: 'Delete a picture.', responses: { 200: { description: '{ id, deleted }' } } },
    },
    '/strata/images/{imageId}/thumbnail': {
      get: { operationId: 'strataThumbnail', summary: 'A picture\'s 200px thumbnail.', responses: { 200: { description: 'the thumbnail' } } },
    },
    '/strata/backup': {
      get: {
        operationId: 'strataBackup',
        summary:     'The last backup of the notes to GitHub: repo (\'\' until one is chosen), local, checkedAt, backedUpAt, commit, result, error, dueAt.',
        responses:   { 200: { description: '{ repo, local, checkedAt, backedUpAt, commit, result, error, running, dueAt }' } },
      },
      post: {
        operationId: 'strataBackupNow',
        summary:     'Back the notes up now, to {repo} or the one chosen (private, made if missing; refused when it holds another Rancher\'s notes), committing only what changed; {local:true} keeps them here.',
        responses:   { 200: { description: 'the same as GET, after the run' } },
      },
    },
    '/strata/search': {
      get: {
        operationId: 'strataSearch',
        summary:     'Notes with every word of q in the title, text or a label name; labels filters with + (and), , (or), -Name (not), *none (unlabelled).',
        responses:   { 200: { description: '[note]' } },
      },
    },
    '/automations/{name}': {
      parameters: [{
        name: 'name', in: 'path', required: true, schema: { type: 'string' },
      }],
      put: {
        operationId: 'saveAutomation',
        summary:     'Save an automation\'s definition (dev-agent-<name>): the body is the definition, kept as sent with createdAt kept and updatedAt now.',
        description: 'The page\'s writes since C4b. The last writer ui-aggregator-api named is kept in the ConfigMap\'s dev.rancher.io/written-by annotation.',
        responses:   { 200: { description: '{ automation }: as saved.' } },
      },
      delete: {
        operationId: 'deleteAutomation',
        summary:     'Remove an automation: its definition, what was kept beside it, and its runs.',
        responses:   { 200: { description: '{ ok }' } },
      },
    },
    '/automations/{name}/runs': {
      parameters: [{
        name: 'name', in: 'path', required: true, schema: { type: 'string' },
      }],
      get: {
        operationId: 'automationRuns',
        summary:     'That automation\'s runs, newest first.',
        responses:   { 200: { description: '{ runs }' } },
      },
      delete: {
        operationId: 'deleteAutomationRuns',
        summary:     'Forget that automation\'s runs and their output.',
        responses:   { 200: { description: '{ ok }' } },
      },
    },
    '/automations/{name}/run': {
      parameters: [{
        name: 'name', in: 'path', required: true, schema: { type: 'string' },
      }],
      post: {
        operationId: 'runAutomation',
        summary:     'Run an automation now.',
        description: 'Body: `{ trigger?, context?, note?, eventId? }`. With `eventId` it runs on that recorded event, as if it had just happened - constraints are not checked; this is by hand.',
        responses:   { 200: { description: '{ run }' } },
      },
    },
    '/automations/{owner}/{name}': {
      parameters: [{
        name: 'owner', in: 'path', required: true, schema: { type: 'string' },
      }, {
        name: 'name', in: 'path', required: true, schema: { type: 'string' },
      }],
      put: {
        operationId: 'saveOwnersAutomation',
        summary:     'Save an automation of {owner}\'s, as PUT /automations/{name} does for the caller\'s own; only {owner} may.',
        responses:   { 200: { description: '{ automation }' } },
      },
      delete: {
        operationId: 'deleteOwnersAutomation',
        summary:     'Remove an automation of {owner}\'s; only {owner} may.',
        responses:   { 200: { description: '{ ok }' } },
      },
    },
    '/automations/{owner}/{name}/run': {
      parameters: [{
        name: 'owner', in: 'path', required: true, schema: { type: 'string' },
      }, {
        name: 'name', in: 'path', required: true, schema: { type: 'string' },
      }],
      post: {
        operationId: 'runOwnersAutomation',
        summary:     'Run an automation of {owner}\'s now, as POST /automations/{name}/run; only {owner} may.',
        responses:   { 200: { description: '{ run }' } },
      },
    },
    '/automations/{owner}/{name}/runs': {
      parameters: [{
        name: 'owner', in: 'path', required: true, schema: { type: 'string' },
      }, {
        name: 'name', in: 'path', required: true, schema: { type: 'string' },
      }],
      delete: {
        operationId: 'deleteOwnersAutomationRuns',
        summary:     'Forget the runs of an automation of {owner}\'s; only {owner} may.',
        responses:   { 200: { description: '{ ok }' } },
      },
    },
    '/github/session': {
      get: {
        operationId: 'githubBrowserSession',
        summary:     'Whether evidence can be uploaded to GitHub at all.',
        description: 'Asked before a review is submitted rather than after, so a review with a screenshot in it fails while there is still something to do about it.',
        responses:   { 200: { description: 'The session.' } },
      },
    },
    '/github/viewer': {
      get: {
        operationId: 'githubViewer',
        summary:     'Whose GitHub token the caller\'s calls are made with.',
        description: 'The login only, never the token: what decides whether a pull request is the caller\'s own. Held a minute.',
        responses:   { 200: { description: '`{ login }`, \'\' when GitHub would not say.' } },
      },
    },
    '/github/read': {
      get: {
        operationId: 'githubRead',
        summary:     'One of the few GitHub reads a page makes live: a pull request, its files, a commit\'s check runs or status.',
        description: '`?path=/repos/owner/name/pulls/1`, `.../pulls/1/files?per_page=100`, `.../commits/<sha>/check-runs?per_page=100` or `.../commits/<sha>/status`, read now as the caller and answered as GitHub answered it. Anything else is a 403. For a description as it is this moment, a review\'s anchors and a merge\'s last look at CI.',
        responses:   { 200: { description: 'GitHub\'s JSON.' }, 403: { description: 'Not one of those reads.' } },
      },
    },
    '/github/collaborators': {
      get: {
        operationId: 'githubCollaborators',
        summary:     'A repository\'s collaborators with push: the people a review can be asked of.',
        description: '`?repo=owner/name`. One page of a hundred, held ten minutes.',
        responses:   { 200: { description: '`{ repo, collaborators: [{ login, avatar, from }] }`.' } },
      },
    },
    '/github/users': {
      get: {
        operationId: 'githubUsers',
        summary:     'GitHub accounts whose login has `q` in it, for a login picker.',
        description: '`?q=` two characters or more of a login, `&limit=` up to 30 (default 8). Held ten minutes per question.',
        responses:   { 200: { description: '`{ q, users: [{ login, avatar, from }] }`.' } },
      },
    },
    '/github/releases': {
      get: {
        operationId: 'githubReleases',
        summary:     'A repository\'s releases, newest first, drafts left out.',
        description: '`?repo=owner/name&limit=` up to 100 (default 30). Held ten minutes. The create form\'s Rancher versions are rancher/rancher\'s.',
        responses:   { 200: { description: '`{ repo, releases: [{ tag, prerelease, at }] }`.' } },
      },
    },
    '/github/issues': {
      get: {
        operationId: 'githubIssues',
        summary:     'Named issues of one repository, as My Work\'s tracker draws them.',
        description: '`?repo=owner/name&numbers=1,2,3` (a hundred at most), read with the caller\'s token. One that is deleted or cannot be seen is left out, and counted in `unreadable`. Held a minute.',
        responses:   { 200: { description: '`{ repo, issues: [{ key, number, url, title, repo, labels, createdAt, milestone, milestoneUrl, milestoneDue, state, assignedAt, projectStatus }], unreadable }`.' } },
      },
    },
    '/my-work/queue': {
      get: {
        operationId: 'myWorkQueue',
        summary:     'What is waiting on the person on GitHub, grouped as My Work draws it.',
        description: [
          'The events poll\'s four searches (asked to review, reviewed and still open, written, assigned),',
          'read every three minutes and sooner when an event feed or a write says something moved, with',
          'what each row draws: `reviewing` (asked, then reviewed; `reviewRequested` says which), `mine`,',
          '`issues` (with their board status) and `unassigned` (rancher/dashboard\'s open issues nobody has),',
          'the last two held five minutes. `poll` says whether the answer is current: `ok`, `late`, `failing`,',
          '`waiting` or `never`, with why. `counts` is what each search said it held; `missing` is rows drawn',
          'without their fields or not at all. Watchable: pushed when it moves.',
        ].join('\n'),
        responses:   { 200: { description: '`{ shape, login, checkedAt, poll: { state, reason }, counts, reviewing, mine, issues, unassigned, unassignedError, projectStatusError, missing }`.' } },
      },
    },
    '/my-work/queue/refresh': {
      post: {
        operationId: 'myWorkQueueRefresh',
        summary:     'Read GitHub for the queue now, and answer it.',
        description: 'The poll runs now (on the process that records events; another asks it to), and the unassigned issues and board statuses are read again.',
        responses:   { 200: { description: 'The queue, as GET /my-work/queue.' } },
      },
    },
    '/my-work/pr/{num}': {
      parameters: [{
        name: 'num', in: 'path', required: true, schema: { type: 'integer' },
      }, {
        name: 'repo', in: 'query', schema: { type: 'string' }, description: 'owner/name. Defaults to rancher/dashboard.',
      }, {
        name: 'fields', in: 'query', schema: { type: 'string' }, description: 'Comma-separated parts to answer with, of meta, commits, files, reviewComments, discussion, reviews, threads, localComments, replyDrafts, run, viewer. The files (with their patches) are most of a whole answer: leave them out unless you need the diff.',
      }, {
        name: 'since', in: 'query', schema: { type: 'string' }, description: 'The `rev` of a copy you hold: answered `{ unchanged: true, rev }` when nothing has moved since.',
      }],
      get: {
        operationId: 'prDetail',
        summary:     'A pull request with everything on it: its state, its files, its checks and its reviews, and its `rev`.',
        description: 'From the store, which reads GitHub when it holds nothing. About 120 KB whole on a large PR, most of it the patches: ask for the `fields` you need, and refresh a kept copy with `since`. `harness pr <n> [fields...]` in a workspace does both.',
        responses:   { 200: { description: 'The pull request.' } },
      },
    },
    '/my-work/pr/{num}/comments': {
      parameters: [{
        name: 'num', in: 'path', required: true, schema: { type: 'integer' },
      }],
      get: {
        operationId: 'listPrComments',
        summary:     'The review comments drafted against this PR, decorated with what they point at.',
        description: 'These are this product\'s own drafts, in a file on the node, not GitHub\'s - a review is written here and submitted in one go.',
        responses:   { 200: { description: 'The comments.' } },
      },
      post: {
        operationId: 'addPrComment',
        summary:     'Draft a comment on a line of the diff.',
        responses:   { 200: { description: 'The comment as stored.' } },
      },
    },
    '/my-work/pr/{num}/threads': {
      parameters: [{
        name: 'num', in: 'path', required: true, schema: { type: 'integer' },
      }],
      get: {
        operationId: 'listPrThreads',
        summary:     'Every review thread on the PR on GitHub: `commentId` is what a reply is drafted against.',
        responses:   { 200: { description: '`{ threads: [{ threadId, commentId, path, line, author, body, replies, lastAuthor, lastBody, lastAt, resolved, resolvedBy, outdated }] }`; `resolvedBy` is the login that resolved it.' } },
      },
    },
    '/my-work/pr/{num}/reply-draft': {
      parameters: [{
        name: 'num', in: 'path', required: true, schema: { type: 'integer' },
      }],
      post: {
        operationId: 'draftThreadReply',
        summary:     'Draft a reply inside an existing review thread, for the person to send.',
        description: [
          'Send `{ commentId, body }` (or `threadId` in place of `commentId`). Nothing is posted: the',
          'draft shows under that thread in the workspace panel, where the person sends it, edits',
          'it or throws it away. One draft per call; draft again to add another.',
        ].join('\n'),
        responses:   { 200: { description: 'The draft as stored.' }, 404: { description: 'No such thread.' } },
      },
    },
    '/my-work/pr/{num}/reply-drafts': {
      parameters: [{
        name: 'num', in: 'path', required: true, schema: { type: 'integer' },
      }],
      get: {
        operationId: 'listReplyDrafts',
        summary:     'The replies drafted into threads on this PR and not sent yet.',
        responses:   { 200: { description: '`[{ id, in_reply_to, body, author, created_at }]`.' } },
      },
    },
    '/my-work/pr/{num}/ci/verdict': {
      parameters: [{
        name: 'num', in: 'path', required: true, schema: { type: 'integer' },
      }],
      get: {
        operationId: 'ciVerdict',
        summary:     'The PR\'s CI as a verdict: `state` green | pending | failing | none, `flakesOnly` when every red check is a known flake, and each red check with its failing assertion (from its job\'s log) and the known flake it matches.',
        responses:   { 200: { description: '`{ pr, sha, state, flakesOnly, pending, total, failing: [{ id, name, url, jobId, run, assertion, flake: { id, note } | null }] }`' } },
      },
    },
    '/my-work/pr/{num}/ci/rerun': {
      parameters: [{
        name: 'num', in: 'path', required: true, schema: { type: 'integer' },
      }],
      post: {
        operationId: 'ciRerun',
        summary:     'Run the failed jobs of each run behind a red check again; `{ flakesOnly: true }` only those that are known flakes, each counted as seen.',
        responses:   { 200: { description: '`{ rerun: [runId], checks: [name], flakes }`' } },
      },
    },
    '/lab': {
      get: { operationId: 'labStatus', summary: 'The lab before you try it: the VPN\'s state, the shared instances the Confluence page lists (the labPage setting; product, location, version, url, node - never their credentials; `?page=` another page), and whether each answers a TCP connect now. When the VPN is down, `tools vpn` asks the person to log in.', responses: { 200: { description: '{ vpn: { phase, connected, note }, instances: [{ product, location, version, url, node, reachable }], page, pageError, checkedAt }' } } },
    },
    '/releases': {
      get: { operationId: 'releasesGet', summary: 'The Releases page\'s sources in one answer, kept five minutes (`?refresh` reads again): the planning page (the releasePlanning setting) and the dates memory, which keeps every dated table the page has had; the dashboard\'s branches-metadata.json, version.js and ui-dynamic-content\'s versions.yaml histories with their pull requests, the release branches, every version\'s tags and step 3\'s setting; each step pull request\'s e2e-test checks; and the Docker Hub, staging (the staging chart index\'s newest head build of each line, dated in the registry) and Prime images. `?refresh` also drops what earlier reads kept. Writes only the dates memory (dev-system/dev-releases), and never after a failed read of it; 404 while the setting is unset.', responses: { 200: { description: '{ at, planning, versions, seed: { releases } | { releases: [], error }, memory: { tables, on, left, error?, writeError? }, confluence: { version, storage } | { error }, github: { data, errors }, step3, step3Prs, tests, testErrors, images: { hub, staging, prime, errors } }' } } },
    },

    '/defaults/layout': {
      get:    { operationId: 'clusterLayoutRead', summary: 'Cluster default My Work layout (`dev-system/dev-my-work`): `{ layout, source }`.', responses: { 200: { description: 'The layout.' } } },
      put:    { operationId: 'clusterLayoutWrite', summary: 'Write the cluster default My Work layout (`a:defaults`): YAML text or `{ layout, readme? }`.', responses: { 200: { description: 'The layout kept.' }, 400: { description: 'Invalid YAML layout.' } } },
      delete: { operationId: 'clusterLayoutDelete', summary: 'Reset the cluster default My Work layout back to built-in (`a:defaults`).', responses: { 200: { description: '{ layout: "", source: "default" }' } } },
    },
    '/settings': {
      get:   { operationId: 'clusterSettingsRead', summary: 'Non-secret cluster settings (`dev-system/dev-settings`), readable by any Workbench user.', responses: { 200: { description: 'The settings.' } } },
      patch: { operationId: 'clusterSettingsPatch', summary: 'Merge validated non-secret keys into `dev-system/dev-settings` (administrators only).', responses: { 200: { description: 'The updated settings.' }, 400: { description: 'Unknown or invalid setting key.' } } },
    },
    '/agent-defaults/choices': {
      get: { operationId: 'agentChoices', summary: 'What each CLI offers to start with, read from it in the agent pod: `{ claude: { models: [{ value, label, efforts }], efforts, modes }, agy: { ... } }`. agy\'s models are one per family, each with the efforts it has.', responses: { 200: { description: 'The choices.' } } },
    },
    '/tours': {
      get: { operationId: 'tours', summary: 'The guided tours on this Rancher, newest saved first: `[{ id, title, summary, channel, about, steps, saved }]`.', responses: { 200: { description: 'The tours.' } } },
    },
    '/tours/{tourId}': {
      get: { operationId: 'tourRead', summary: 'One guided tour, as saved (tour-format.mjs).', responses: { 200: { description: 'The tour.' }, 404: { description: 'No tour of that id.' } } },
      put: { operationId: 'tourSave', summary: 'Save a guided tour (the my-guided-tour skill; tour-format.mjs): `{ format: 1, id, title, steps }`, the id the path\'s, at most 96 KB. It replaces a tour of that id.', responses: { 200: { description: '`{ id, saved: { at } }`.' }, 400: { description: 'Not a tour, or too big.' } } },
    },
    '/comment-style': {
      get: { operationId: 'commentStyle', summary: 'How a comment or reply should read on GitHub, as the person set it: `{ maxSentences, maxChars, noShas, noClassNames, noAgreeing, noCommands, noEmDash, videoOwnLine }` (a limit of 0 is none).', responses: { 200: { description: 'The profile.' } } },
      put: { operationId: 'commentStyleSave', summary: 'Change the profile; every key is optional.', responses: { 200: { description: 'The profile kept.' } } },
    },
    '/comment-style/check': {
      post: { operationId: 'commentStyleCheck', summary: 'Check a body against the profile before it is posted or drafted: `{ body, review? }` (`review` for a review finding, which may carry a suggestion block). Answers each problem with the text that tripped it.', responses: { 200: { description: '{ problems: [string] }' } } },
    },
    '/ci/flakes': {
      get: { operationId: 'ciFlakes', summary: 'The known flaky tests: `{ flakes: [{ id, job, assertion, note, reruns, lastRerunAt, lastPr }] }`, `job` and `assertion` regular expressions matched against a red check\'s name and its job log\'s failing assertion.', responses: { 200: { description: 'The registry.' } } },
      post: { operationId: 'ciFlakeAdd', summary: 'Add a known flake once triage has shown a failure is not the PR\'s: `{ job, assertion, note }`.', responses: { 200: { description: 'The entry.' }, 400: { description: 'A pattern that does not compile.' } } },
    },
    '/ci/flakes/{id}': {
      delete: { operationId: 'ciFlakeRemove', summary: 'Take a flake off the registry (fixed, or never one).', responses: { 200: { description: '{ flakes }' } } },
    },
    '/ci/flakes/{id}/seen': {
      post: { operationId: 'ciFlakeSeen', summary: 'Count a rerun of this flake: `{ repo, pr }`.', responses: { 200: { description: '{ id, reruns }' } } },
    },
    '/my-work/pr/{num}/review-scope': {
      parameters: [{
        name: 'num', in: 'path', required: true, schema: { type: 'integer' },
      }],
      get: {
        operationId: 'reviewScope',
        summary:     'Whether another review has anything new to read: commits (by committer date) or anybody else\'s comments or reviews since the later of the last completed review run\'s start and the caller\'s own last review. What the review buttons ask before starting an agent.',
        responses:   { 200: { description: '`{ unchanged, since, by: run | review, commits, comments, reviews, head }`' } },
      },
    },
    '/my-work/pr/{num}/reply-drafts/send': {
      parameters: [{
        name: 'num', in: 'path', required: true, schema: { type: 'integer' },
      }],
      post: {
        operationId: 'sendReplyDrafts',
        summary:     'Every drafted reply, each marked good, posted as one review of the caller\'s (`{ body? }` its note); `rerequest: true` also asks the reviewers who commented or asked for changes to review again, `rerequest: "only"` does just that. A review is never left pending: a failure deletes it.',
        responses:   { 200: { description: '`{ sent, url, rerequested, rerequestError? }`' }, 409: { description: 'A reply not marked good, a thread gone, or a review of the caller\'s already pending.' } },
      },
    },
    '/my-work/pr/{num}/reply-drafts/{commentId}': {
      parameters: [
        { name: 'num', in: 'path', required: true, schema: { type: 'integer' } },
        { name: 'commentId', in: 'path', required: true, schema: { type: 'integer' }, description: 'The draft\'s id, as the list gives it.' },
      ],
      put: {
        operationId: 'amendReplyDraft',
        summary:     'Change a drafted reply\'s wording, `{ body }` (an agent\'s change makes it unjudged again), or mark it good or not, `{ status: approved | pending }`.',
        responses:   { 200: { description: 'The draft.' }, 404: { description: 'No such draft.' } },
      },
      delete: {
        operationId: 'discardReplyDraft',
        summary:     'Throw a drafted reply away. The panel does this after sending one.',
        responses:   { 200: { description: 'Gone.' } },
      },
    },
    '/my-work/pr/{num}/comments/{commentId}': {
      parameters: [{
        name: 'num', in: 'path', required: true, schema: { type: 'integer' },
      }, {
        name: 'commentId', in: 'path', required: true, schema: { type: 'integer' }, description: "The comment's id, as the list gives it.",
      }],
      put: {
        operationId: 'editPrComment',
        summary:     'Change a drafted comment.',
        responses:   { 200: { description: 'The comment as stored.' }, 404: { description: 'No comment of that id.' } },
      },
      delete: {
        operationId: 'dropPrComment',
        summary:     'Delete a drafted comment.',
        responses:   { 200: { description: '{ ok }' } },
      },
    },
    '/my-work/pr/{num}/file': {
      parameters: [{
        name: 'num', in: 'path', required: true, schema: { type: 'integer' },
      }, {
        name: 'path', in: 'query', required: true, schema: { type: 'string' }, description: 'A path in the pull request.',
      }, {
        name: 'repo', in: 'query', schema: { type: 'string' },
      }],
      get: {
        operationId: 'prFile',
        summary:     'One file of the pull request, at its head.',
        description: 'For reading around a diff hunk: the patch alone is a few lines of context, and a comment usually needs more.',
        responses:   { 200: { description: 'The file.' } },
      },
    },
    '/my-work/pr/{num}/commits-diff': {
      parameters: [{
        name: 'num', in: 'path', required: true, schema: { type: 'integer' },
      }, {
        name: 'repo', in: 'query', schema: { type: 'string' },
      }],
      get: {
        operationId: 'prCommitsDiff',
        summary:     'What changed between two points of the pull request.',
        description: 'What a second pass over a PR needs: the changes since the review, rather than the whole diff again.',
        responses:   { 200: { description: 'The diff.' } },
      },
    },
    '/my-work/pr/{num}/review-run': {
      parameters: [{
        name: 'num', in: 'path', required: true, schema: { type: 'integer' },
      }],
      get: {
        operationId: 'reviewRun',
        summary:     'The state of the review being written for this PR.',
        responses:   { 200: { description: 'The run.' } },
      },
      post: {
        operationId: 'saveReviewRun',
        summary:     'Record where the review has got to.',
        description: 'How a skill reports its progress through a review that outlives any one turn.',
        responses:   { 200: { description: 'The run as stored.' } },
      },
    },
    '/my-work/pr/{num}/upload': {
      parameters: [{
        name: 'num', in: 'path', required: true, schema: { type: 'integer' },
      }],
      post: {
        operationId: 'uploadEvidence',
        summary:     "One piece of a comment's evidence, on GitHub's CDN and ready to embed.",
        description: 'Takes `{ path }` - a file in the agent workspace - and answers `{ href, cached, name, kind }`. A review\'s submit uploads its evidence itself; this is for attaching a file to something else.',
        responses:   { 200: { description: 'The uploaded file.' }, 500: { description: 'No such file in the agent workspace.' } },
      },
    },
    '/my-work/pr/{owner}/{name}/{num}/review': {
      get: {
        operationId: 'reviewDocument',
        summary:     'The review of owner/name#num whole: `{ repo, number, home, comments, replyDrafts, run, submit, rev }`.',
        description: 'Watchable. Every /my-work/pr/{num}/... path is served as /my-work/pr/{owner}/{name}/{num}/... too, which names the repository; the number-only form is an alias for one release, read as the calling workspace\'s repository (or the only one with that number) and logged.',
        responses:   { 200: { description: 'The review document.' } },
      },
    },
    '/my-work/pr/{owner}/{name}/{num}/review/submit': {
      post: {
        operationId: 'submitReview',
        summary:     'Post the approved findings as one review and stamp them, once: `{ event, note, key? }`.',
        description: 'event is COMMENT, APPROVE or REQUEST_CHANGES. The idempotency key (a hash of the findings sent) goes into the review body as `<!-- dev-review: key -->` and into submit.json before anything is posted; a retry after a failure looks for a review carrying it on GitHub before posting again. A 409 when nothing is left or a finding is not approved; `already` when it was found posted.',
        responses:   { 200: { description: '{ url, posted, moved, reviewId, key, already, review }' } },
      },
    },
    '/my-work/jira/{key}/detail': {
      parameters: [{
        name: 'key', in: 'path', required: true, schema: { type: 'string' }, description: 'A Jira issue key, e.g. SURE-12345.',
      }],
      get: {
        operationId: 'jiraDetail',
        summary:     'The whole ticket: the report as the customer wrote it, every comment, and the attachments.',
        description: 'The attachments are where the HAR files and screenshots that decide a reproduction live; each carries a `url` on this service, because Jira wants a token no browser can attach.',
        responses:   { 200: { description: 'The ticket.' } },
      },
    },
    '/my-work/jira/{key}/options': {
      parameters: [{
        name: 'key', in: 'path', required: true, schema: { type: 'string' },
      }],
      get: {
        operationId: 'jiraOptions',
        summary:     "What this ticket's fields may be set to, and the moves its workflow allows.",
        responses:   { 200: { description: 'The choices.' } },
      },
    },
    '/my-work/jira/{key}/recommendation': {
      parameters: [{
        name: 'key', in: 'path', required: true, schema: { type: 'string' },
      }],
      get: {
        operationId: 'jiraRecommendation',
        summary:     'The proposal waiting on a person, what the ticket says today, and the legal moves.',
        responses:   { 200: { description: 'The recommendation and the ticket it is about.' } },
      },
      post: {
        operationId: 'saveJiraRecommendation',
        summary:     'What a triage step concluded, for a person to approve.',
        description: 'Send `reason` - your conclusion, which the panel posts to the ticket verbatim as the comment the reporter reads - and whichever of `toStatus`, `assignee`, `team`, `fixVersions`, `affectsVersions`, `labels`, `resolution` or `links` it calls for, plus `attachments` (`[{path, caption}]`, paths in your workspace) for the evidence. `githubIssue` carries either a draft (`{title, body, labels}`) or `{existing}` where an issue already covers it. One pending recommendation per bug: filing again supersedes the last.',
        responses:   { 200: { description: 'The recommendation as stored.' }, 400: { description: 'Nothing in it to apply.' } },
      },
      put: {
        operationId: 'amendJiraRecommendation',
        summary:     'Correct the prose of the proposal that is pending.',
        description: 'Send `reason`, the conclusion that Apply posts as the comment (`comment` is still accepted, and posted only where there is no reason). Only those two change; `post` supersedes the whole recommendation and would drop the attachments and the GitHub draft with it. For a person putting right what is about to be applied, which is why it keeps the same `createdAt`.',
        responses:   { 200: { description: 'The recommendation as stored.' }, 400: { description: 'Neither reason nor comment was sent.' }, 404: { description: 'Nothing pending for that bug.' } },
      },
    },
    '/my-work/jira/{key}/recommendation/github': {
      parameters: [{
        name: 'key', in: 'path', required: true, schema: { type: 'string' },
      }],
      post: {
        operationId: 'attachJiraGithubIssue',
        summary:     'Add the GitHub issue to the recommendation that is already pending.',
        description: 'For a step that concluded first and drafted second: filing a recommendation again supersedes, which would throw away the comment and the attachments somebody is part-way through reading. Copy nothing from Jira into the draft.',
        responses:   { 200: { description: 'The recommendation.' }, 404: { description: 'Nothing pending for that bug.' } },
      },
    },
    '/my-work/jira/{key}/recommendation/dismiss': {
      parameters: [{
        name: 'key', in: 'path', required: true, schema: { type: 'string' },
      }],
      post: {
        operationId: 'dismissJiraRecommendation',
        summary:     'Put the pending proposal aside without applying it.',
        description: 'Nothing is written to Jira. The next step that runs files a fresh one.',
        responses:   { 200: { description: 'Dismissed.' }, 404: { description: 'Nothing pending for that bug.' } },
      },
    },
    '/my-work/jira/{key}/apply': {
      parameters: [{
        name: 'key', in: 'path', required: true, schema: { type: 'string' },
      }],
      post: {
        operationId: 'applyJira',
        summary:     'Write to the ticket: the evidence, the comment, the fields, then the move.',
        description: 'The one route here that changes a customer-visible ticket. `attachments` is a list of paths under the workspace\'s artifacts, uploaded FIRST so a comment embedding one (`!shot.png|thumbnail!`) never lands before the file it names; the transition goes LAST, so a failed move never leaves a comment promising something that did not happen.',
        responses:   { 200: { description: 'What was changed.' }, 400: { description: 'That move is not legal from where it stands.' } },
      },
    },
    '/my-work/jira/{key}/attach': {
      parameters: [{
        name: 'key', in: 'path', required: true, schema: { type: 'string' },
      }],
      post: {
        operationId: 'attachToJira',
        summary:     'Put one file from the bug\'s workspace onto the ticket.',
        description: 'Takes `{ path }` - a file under the workspace\'s artifacts. One at a time on purpose: a reproduction video shows a customer their own cluster.',
        responses:   { 200: { description: 'The attachment.' }, 404: { description: 'No such file.' } },
      },
    },
    '/my-work/jira/{key}/run/{action}': {
      parameters: [
        {
          name: 'key', in: 'path', required: true, schema: { type: 'string' },
        },
        {
          name: 'action', in: 'path', required: true, schema: { type: 'string', enum: ['review', 'reproduce', 'unstick', 'fix'] },
        },
      ],
      get: {
        operationId: 'jiraRun',
        summary:     'Where this triage step has got to.',
        responses:   { 200: { description: 'The run.' } },
      },
      post: {
        operationId: 'saveJiraRun',
        summary:     'Report where this triage step has got to.',
        description: 'The same states as a review run, so a step that outlives a turn can be picked up where it stopped.',
        responses:   { 200: { description: 'The run as stored.' } },
      },
    },
    '/rancher/versions': {
      get: {
        operationId: 'rancherVersions',
        summary:     'The Rancher server tags a Prime build can be made from.',
        description: '`?registry=prime-staging` is the newest head build of each line (newest main first) then the newest alphas and RCs, from the staging chart repository; `?registry=prime` is the released `vX.Y.Z` tags on registry.rancher.com. Staging has no floating `head` tag: every build is `vX.Y.Z-<sha>-head`.',
        responses:   { 200: { description: '`{ registry, default, versions: [{ tag, note }] }`.' } },
      },
    },
    '/rancher/image': {
      get: {
        operationId: 'rancherImage',
        summary:     'Whether a rancher/rancher tag is there to pull.',
        description: '`?registry=` community, prime-staging or prime, and `?tag=`. Asked of the registry anonymously, the way a node pulls. 502 when the registry would not say.',
        responses:   { 200: { description: '`{ registry, host, repo, tag, exists }`.' } },
      },
    },
    '/confluence/search': {
      get: {
        operationId: 'confluenceSearch',
        summary:     'Search the Confluence server the confluenceBase setting names.',
        description: '`?q=` words to find, `&space=` a space key, `&type=blogpost` for blog posts, `&limit=` up to 50 (default 10); or `?cql=` for anything else. Each result has the `id` that `/confluence/pages/{id}` reads. 400 until somebody sets CONFLUENCE_TOKEN in Settings; 503 while external-services-api, which makes the call, is not answering.',
        responses:   { 200: { description: '`{ cql, total, results: [{ id, title, space, updated, url }] }`.' } },
      },
    },
    '/confluence/pages/{pageId}': {
      parameters: [{
        name: 'pageId', in: 'path', required: true, schema: { type: 'integer' }, description: "The page's id, from a search or the page's URL.",
      }],
      get: {
        operationId: 'confluencePage',
        summary:     'One Confluence page, as text.',
        description: 'Headings, lists, tables and code kept as plain text. Cut at 200,000 characters, and `truncated` says when.',
        responses:   { 200: { description: '`{ id, title, space, version, updated, url, ancestors, text, truncated }`.' } },
      },
    },
    '/jira-attachment/{attachmentId}/{name}': {
      parameters: [
        {
          name: 'attachmentId', in: 'path', required: true, schema: { type: 'integer' }, description: "The attachment's id, as `detail` gives it.",
        },
        {
          name: 'name', in: 'path', required: false, schema: { type: 'string' }, description: 'The filename, for the sake of what downloads it.',
        },
      ],
      get: {
        operationId: 'jiraAttachment',
        summary:     "One Jira attachment's bytes.",
        description: 'The reporter\'s screenshots, HARs and logs. Fetched through here with the token (external-services-api holds it), because Jira wants a bearer token and a browser has no way to attach one to an <img>. 503 while external-services-api is not answering.',
        responses:   { 200: { description: 'The file.' } },
      },
    },
    '/my-work/jira/queue': {
      get: {
        operationId: 'jiraQueue',
        summary:     'The SURE bugs the UI team owns, by the team\'s saved filters.',
        description: '`myself` and one search per filter (New, To Review, Waiting for Reporter, To Do, All), held a minute and shared; `?fresh=1` reads them again now. `configured` is false when there is no Jira token or Jira refused it; a filter that fails carries its own `error`. 503 while external-services-api is not answering. Watchable.',
        responses:   { 200: { description: '`{ login, dashboardUrl, configured, categories: [{ id, label, filterId, hint, action, needsProject, url, total, bugs, error? }] }`.' } },
      },
    },
    '/my-work/jira/changes': {
      get: {
        operationId: 'jiraChanges',
        summary:     'Every write made to Jira from here, newest first.',
        description: "What was done during a rotation, which Jira's own per-issue history cannot answer. `?days=` bounds it.",
        responses:   { 200: { description: 'The log.' } },
      },
      delete: {
        operationId: 'clearJiraChanges',
        summary:     'Start a fresh rotation.',
        description: 'Clears only what was recorded here. Nothing in Jira is undone.',
        responses:   { 200: { description: 'How many lines were cleared.' } },
      },
    },
    '/my-work/dependabot': {
      parameters: [{
        name: 'repo', in: 'query', schema: { type: 'string' },
      }],
      get: {
        operationId: 'dependabotPrs',
        summary: 'The open Dependabot pull requests.',
        responses: { 200: { description: 'The pull requests.' } },
      },
    },
    '/my-work/dependabot/pr/{num}/review-context': {
      parameters: [{
        name: 'num', in: 'path', required: true, schema: { type: 'integer' },
      }, {
        name: 'repo', in: 'query', schema: { type: 'string' },
      }],
      get: {
        operationId: 'dependabotContext',
        summary:     'What is needed to judge one Dependabot bump: the versions, the changelog and what depends on it.',
        responses:   { 200: { description: 'The context.' } },
      },
    },
    '/my-work/dependabot/reviews': {
      get: {
        operationId: 'dependabotReviews',
        summary:     'Every verdict recorded against a Dependabot PR, by number.',
        responses:   { 200: { description: '{ reviews }' } },
      },
    },
    '/my-work/dependabot/reviews/{num}': {
      parameters: [{
        name: 'num', in: 'path', required: true, schema: { type: 'integer' },
      }],
      put: {
        operationId: 'saveDependabotReview',
        summary:     'Record a verdict on one Dependabot PR.',
        responses:   { 200: { description: 'The verdict as stored.' } },
      },
      delete: {
        operationId: 'dropDependabotReview',
        summary:     'Forget the verdict, so the PR is judged again.',
        responses:   { 200: { description: '{ ok }' } },
      },
    },
    '/workspace/{name}/media/file': {
      parameters: [{
        name: 'name', in: 'path', required: true, schema: { type: 'string' }, description: 'A workspace, or `set/<name>` for the artifacts kept from a deleted one.',
      }, {
        name: 'path', in: 'query', required: true, schema: { type: 'string' }, description: 'A path as the listing gives it.',
      }],
      get: {
        operationId: 'artifactFile',
        summary:     'One artifact, as itself.',
        description: 'Served with its own content type and with `Range` honoured, so a recording can be scrubbed rather than downloaded whole. This is the URL the listing is turned into; it is given a path of its own here because a route described only inside another route\'s prose is a route nothing can be written against.',
        responses:   { 200: { description: 'The file.' }, 206: { description: 'The range asked for.' }, 404: { description: 'No such file.' } },
      },
    },
    '/share': {
      post: {
        operationId: 'createShare',
        summary:     'Create a workspace share stamped with the acting caller as owner (F20.2); refuses workspaces without an AppInstance and Viewers.',
        responses:   { 200: { description: 'The share metadata.' }, 400: { description: 'Missing workspace.' }, 403: { description: 'Not allowed.' }, 404: { description: 'No AppInstance for workspace.' } },
      },
    },
    '/members': {
      get: {
        operationId: 'listMembers',
        summary:     'List members and legacy stock-role bindings on the caller\'s own Rancher project (P6.4, N2.10).',
        responses:   { 200: { description: 'The project members and stockMembers.' } },
      },
    },
    '/members/search': {
      get: {
        operationId: 'searchMembers',
        summary:     'Fallback Rancher user search excluding internal system accounts (P6.4, Q2a).',
        responses:   { 200: { description: 'Matching Rancher users.' } },
      },
    },
    '/members/project': {
      post: {
        operationId: 'makeMemberProject',
        summary:     'The caller\'s own Rancher project, made when they have none, for their first share.',
        responses:   { 200: { description: '`{ projectId }`.' } },
      },
    },
    '/members/notify': {
      post: {
        operationId: 'notifyMembers',
        summary:     'Trigger immediate project-members sync and record share audit and bell notification (P6.4).',
        responses:   { 200: { description: 'Sync result.' } },
      },
    },
    '/members/notifications': {
      get: {
        operationId: 'memberNotifications',
        summary:     'Read the caller\'s share bell notifications (share-bell.json).',
        responses:   { 200: { description: 'Share bell items and unread count.' } },
      },
    },
    '/members/notifications/read': {
      post: {
        operationId: 'readMemberNotifications',
        summary:     'Mark the caller\'s share bell notifications as read.',
        responses:   { 200: { description: 'Updated share bell items.' } },
      },
    },
    '/me/ended-conversations/{id}': {
      parameters: [{
        name: 'id', in: 'path', required: true, schema: { type: 'string' },
      }],
      delete: {
        operationId: 'closeEndedConversation',
        summary:     'Put away one of the caller\'s conversations that ended with their share of a workspace: `GET /conversations` lists it no longer. The transcript stays.',
        responses:   { 200: { description: '{ ok: true }' }, 404: { description: 'It is not one of those.' } },
      },
    },
    '/workspaces/{name}/seen': {
      parameters: [{
        name: 'name', in: 'path', required: true, schema: { type: 'string' },
      }],
      post: {
        operationId: 'markWorkspaceSeen',
        summary:     'Record that the caller has seen a shared workspace, clearing its unseen pulse (P6.4).',
        responses:   { 200: { description: 'Seen timestamp.' } },
      },
    },
    '/share/{workspace}/{name}.tar.gz': {
      parameters: [{
        name: 'workspace', in: 'path', required: true, schema: { type: 'string' },
      }, {
        name: 'name', in: 'path', required: true, schema: { type: 'string' },
      }],
      get: {
        operationId: 'shareTarball',
        summary:     'A workspace share, as a tarball.',
        responses:   { 200: { description: 'The archive.' }, 404: { description: 'No such share.' } },
      },
    },
    '/workspace/{name}/media': {
      parameters: [{
        name: 'name', in: 'path', required: true, schema: { type: 'string' },
      }],
      get: {
        operationId: 'listArtifacts',
        summary:     "Everything under a workspace's artifacts directory, newest first.",
        description: "What an agent left behind: recordings, screenshots, logs, reports. `?media=1` returns only the images and videos, which is what the review panel asks for. `?groups=<n>` answers with the directory as a directory instead - `{ groups: [{ dir, count, size, mtimeMs, files }], total, truncated }`, one group per top-level directory (`dir: ''` for the loose files) carrying its newest n files - and `?dir=<name>&offset=&limit=` with one group a page at a time, `{ files, count }`. One file is fetched from the same path plus `/file?path=<its path>`, and a `Range` is honoured.",
        responses:   { 200: { description: '{ files: [{ path, name, type, size, mtimeMs }] }' } },
      },
    },
  },
};
