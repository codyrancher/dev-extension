// A workspace an automation makes without starting the agent (start=0: the pull request's author is
// not on the team) still comes up with a conversation in it.
//
// lte-pr-857 (rancher/security-ui-exts#857, by someone off the team) was made and prepared with no
// conversation registered, so its page showed an empty strip under the + and read as stalled. Its
// checkout had also failed - the pull request was fetched from rancher/dashboard - and nothing said
// so, because the checkout script prints CHECKOUT-OK last whatever happened above it.
//
// server.mjs cannot be imported (it reads a service account token at load), so the functions are
// taken out of its source and run against a fake agent pod - the code under test is the code that
// ships, as in repo-of-caller.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const source = fs.readFileSync(new URL('../dev-api/server.mjs', import.meta.url), 'utf8');

function slice(name) {
  const start = source.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));
  const end = source.indexOf('\n}\n', start);

  assert.ok(start >= 0 && end > start, `server.mjs has no ${ name }`);

  return source.slice(start, end + 2);
}

function line(prefix) {
  const at = source.indexOf(prefix);

  assert.ok(at >= 0, `server.mjs has no ${ prefix }`);

  return source.slice(at, source.indexOf('\n', at));
}

/** The agent pod's sessions.sh, as far as these functions use it: conversations by workspace. */
function agentPod(existing = {}) {
  const conversations = new Map(Object.entries(existing).map(([ws, list]) => [ws, list.map(([id, title]) => ({ id, title }))]));
  const calls = [];
  const agentSessions = async(verb, ...args) => {
    calls.push([verb, ...args]);
    if (verb === 'list') {
      return { out: (conversations.get(args[0]) || []).map((c) => `${ c.id }\t${ c.title }\t\n`).join('') };
    }
    if (verb === 'new') {
      const list = conversations.get(args[0]) || [];
      const id = `p-${ args[0] }${ args[1] ? `_${ args[1] }` : '' }-${ list.length + 1 }`;

      conversations.set(args[0], [...list, { id, title: '' }]);

      return { out: `${ id }\n` };
    }
    if (verb === 'rename') {
      for (const list of conversations.values()) {
        const found = list.find((c) => c.id === args[0]);

        if (found) {
          found.title = args[1];
        }
      }

      return { out: 'ok\n' };
    }
    if (verb === 'ids') {
      return { pod: { metadata: { namespace: 'dev-agents', name: 'agent-0' } }, out: '@@END\n' };
    }
    throw new Error(`unexpected sessions.sh ${ verb }`);
  };

  return { conversations, calls, agentSessions };
}

/**
 * reviewHere, startReviewHere, reviewAgainHere and what they call, with the cluster stubbed. `steps`
 * is the order things happened in; `prepare` is what preparing the workspace does.
 */
function load({ exists = false, existing = {}, prepare = async() => {} } = {}) {
  const pod = agentPod(existing);
  const steps = [];
  const stubs = {
    agentSessions:           async(...a) => {
      steps.push(`sessions ${ a[0] }`);

      return pod.agentSessions(...a);
    },
    reviewWorkspaceName:     async(n) => ({ name: `lte-pr-${ n }`, exists, instances: [] }),
    makeReviewWorkspace:     async() => {
      steps.push('make');

      return { rancherUrl: 'https://rancher.example' };
    },
    k8s:                     async() => ({ spec: { values: { rancherUrl: 'https://rancher.example' } } }),
    INSTANCES:               '/apis/appsplus.io/v1alpha1/appinstances',
    finishReviewWorkspace:   async() => steps.push('finish'),
    reviewWorkspacePod:      async() => {
      steps.push('pod');

      return { namespace: 'dev-x', pod: 'p' };
    },
    REVIEW_POD_WAIT_MS:      1000,
    prepareReviewWorkspace:  async(...a) => {
      steps.push('prepare');

      return prepare(...a);
    },
    registerReviewConversation: async() => {
      steps.push('register review');

      return { id: 'p-lte-pr-7_pr-7-review-1', already: false };
    },
    startReviewPane:         async(ws, id) => steps.push(`start pane ${ id }`),
    podExec:                 async(...a) => {
      steps.push(`exec ${ a[3].join(' ').slice(0, 60) }`);

      return '';
    },
    readReview:              async() => null,
    writeReview:             async() => {},
    rememberReviewWorkspace: () => {},
    liveReviewOf:            () => null,
    ghRest:                  async() => ({ head: { sha: 'abc' } }),
  };
  const names = Object.keys(stubs);
  const body = [
    line('class NeedsDashboard'),
    line('const CONVERSATION_ID ='),
    line('const QUIET_CONVERSATION_TITLE ='),
    slice('failure'),
    slice('registerQuietConversation'),
    slice('readyReviewWorkspace'),
    slice('startReviewHere'),
    slice('reviewHere'),
    slice('reviewAgainHere'),
    'return { reviewHere, reviewAgainHere, NeedsDashboard };',
  ].join('\n');
  // eslint-disable-next-line no-new-func
  const made = new Function(...names, body)(...names.map((n) => stubs[n]));

  return { ...made, steps, pod };
}

test('start=0 registers a conversation, before the workspace is prepared, and says nothing to it', async() => {
  const { reviewHere, steps, pod } = load();
  const answer = await reviewHere(857, 'rancher/security-ui-exts', 'feat(#851): default active policy deletion', false);

  const made = pod.conversations.get('lte-pr-857');

  assert.equal(made.length, 1, 'one conversation in the workspace');
  assert.equal(made[0].title, 'Conversation', 'not "Review #857": an open one of that name blocks a later review');
  assert.equal(answer.conversation, made[0].id);
  assert.equal(answer.started, false);
  assert.match(answer.note, /no review was started in it, and its conversation is there/);
  assert.ok(steps.indexOf('sessions new') < steps.indexOf('prepare'), `registered first: ${ steps.join(', ') }`);
  assert.ok(!steps.some((s) => /^exec .*queue/.test(s)), 'no prompt queued');
  assert.ok(!steps.some((s) => s.startsWith('start pane')), 'no pane started: an idle claude with no transcript is never closed');
  assert.ok(!steps.includes('register review'), 'not the review\'s conversation');
});

test('start=0 leaves a workspace that already has a conversation as it is', async() => {
  const { reviewHere, pod } = load({ exists: true, existing: { 'lte-pr-857': [['p-lte-pr-857-1', 'Conversation']] } });
  const answer = await reviewHere(857, 'rancher/security-ui-exts', '', false);

  assert.equal(pod.conversations.get('lte-pr-857').length, 1);
  assert.equal(answer.conversation, 'p-lte-pr-857-1');
  assert.ok(!pod.calls.some(([verb]) => verb === 'new'));
});

test('start=0 keeps the conversation when preparing fails, and the error says where it is', async() => {
  const { reviewHere, pod } = load({
    prepare: async() => {
      throw new Error('Pull request #857\'s head did not check out, so the tree is not the change to review: fatal: couldn\'t find remote ref pull/857/head.');
    },
  });

  await assert.rejects(reviewHere(857, 'rancher/security-ui-exts', '', false), (e) => {
    assert.equal(e.status, 500);
    assert.match(e.message, /did not check out/);
    assert.match(e.message, /lte-pr-857 has its conversation to work in; no review was started/);

    return true;
  });
  assert.equal(pod.conversations.get('lte-pr-857').length, 1, 'registered before the failure, and still there');
});

test('start=0 waiting on a dashboard still has its conversation', async() => {
  let needs;
  const loaded = load({
    prepare: async() => {
      throw new needs('No Rancher token of yours works from here, and minting one takes a dashboard.');
    },
  });

  needs = loaded.NeedsDashboard;
  const answer = await loaded.reviewHere(857, 'rancher/security-ui-exts', '', false);

  assert.equal(answer.waiting, true);
  assert.equal(answer.conversation, loaded.pod.conversations.get('lte-pr-857')[0].id);
});

test('start=1 is still the review\'s own conversation, with its prompt, and no quiet one beside it', async() => {
  const { reviewHere, steps, pod } = load();

  await reviewHere(7, 'rancher/dashboard', 'Fix it', true);

  assert.ok(steps.includes('register review'));
  assert.ok(steps.includes('start pane p-lte-pr-7_pr-7-review-1'));
  assert.equal(pod.conversations.get('lte-pr-7'), undefined, 'no "Conversation" registered');
});

test('review-again with start=0 registers a conversation in a workspace that has none', async() => {
  const { reviewAgainHere, steps, pod } = load({ exists: true });
  const answer = await reviewAgainHere(857, 'rancher/security-ui-exts', 'abc', false);

  assert.equal(pod.conversations.get('lte-pr-857')[0].title, 'Conversation');
  assert.equal(answer.conversation, pod.conversations.get('lte-pr-857')[0].id);
  assert.ok(steps.indexOf('sessions new') < steps.indexOf('prepare'));
  assert.ok(!steps.some((s) => s.startsWith('start pane')));
});

/** prepareReviewWorkspace with every pod step answering, and the checkout answering `checkouts` in turn. */
function preparing(checkouts) {
  const asked = [];
  const stubs = {
    baseScript:              () => 'BASE',
    seedMark:                () => 'v1',
    seedVersion:             async() => 'v1',
    seedCurrent:             () => true,
    seedCheckScript:         () => 'SEEDCHECK',
    seedScript:              () => 'SEED',
    toolsCheckScript:        () => 'TOOLSCHECK',
    toolsMissing:            () => [],
    toolsScript:             () => 'TOOLS',
    reviewRancherToken:      async() => 'token-x:abc',
    githubToken:             async() => 'gh-token',
    githubViewer:            async() => 'someone',
    environmentScript:       () => 'ENV',
    cdpBase:                 async() => 'http://cdp',
    GITHUB_BROWSER_CDP:      'http://github-browser',
    DEV_API_FOR_PODS:        'http://dev-api',
    NeedsDashboard:          class extends Error {},
    secretFromStores:        async() => '',
    k8s:                     async() => ({ spec: { values: { repo: 'rancher/security-ui-exts' } } }),
    INSTANCES:               '/apis/appsplus.io/v1alpha1/appinstances',
    checkoutScript:          (o) => `CHECKOUT ${ o.repo } ${ o.pr }`,
    REVIEW_CHECKOUT_TRIES:   3,
    REVIEW_CHECKOUT_RETRY_MS: 0,
    inReviewWorkspace:       async(target, ws, script) => {
      asked.push(script);
      if (script.startsWith('CHECKOUT')) {
        return checkouts[Math.min(asked.filter((s) => s.startsWith('CHECKOUT')).length, checkouts.length) - 1];
      }

      return { BASE: 'BASE-OK', ENV: 'ENV-OK' }[script] || '';
    },
  };
  const names = Object.keys(stubs);
  // eslint-disable-next-line no-new-func
  const prepare = new Function(...names, `${ slice('prepareReviewWorkspace') }\nreturn prepareReviewWorkspace;`)(...names.map((n) => stubs[n]));

  return { prepare: (number) => prepare({ namespace: 'dev-x', pod: 'p' }, 'lte-pr-857', number, 'https://rancher.example', () => {}), asked };
}

const FAILED_FETCH = 'fatal: couldn\'t find remote ref pull/857/head\nCHECKOUT-PENDING\nCHECKOUT-OK\n';

test('a pull request whose head never checks out is an error, with git\'s reason, not a success', async() => {
  const { prepare, asked } = preparing([FAILED_FETCH]);

  await assert.rejects(prepare(857), /Pull request #857's head did not check out, so the tree is not the change to review: fatal: couldn't find remote ref pull\/857\/head/);
  assert.equal(asked.filter((s) => s.startsWith('CHECKOUT')).length, 3, 'asked again before believing it');
  assert.ok(asked.includes('CHECKOUT rancher/security-ui-exts 857'), 'from the Installation\'s repository');
});

test('a checkout still landing is waited for', async() => {
  const { prepare } = preparing(['CHECKOUT-PENDING\nCHECKOUT-OK\n', 'CHECKOUT-OK\n']);

  await prepare(857);
});

test('no clone yet is left for later, as before', async() => {
  const { prepare } = preparing(['NO-CHECKOUT\n']);

  await prepare(857);
});

test('the rail does not stretch an empty strip over its "No conversation" message', () => {
  const rail = fs.readFileSync(new URL('../components/WorkspaceRail.vue', import.meta.url), 'utf8');

  assert.match(rail, /class="workspace-rail__live-tabs"\s*\n\s*:class="\{ 'workspace-rail__live-tabs--empty': !railConversations\.length \}"/);
  assert.match(rail, /&__live-tabs--empty \{\s*flex: 0 0 auto;\s*\}/);
});
