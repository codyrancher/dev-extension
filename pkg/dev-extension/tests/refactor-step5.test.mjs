// Step 5 of the data-model refactor: /vpn and /tools pushed by the routes that change them and read
// on an adaptive floor, one secret-store LIST for every key, rancher-master held, and hub loops that
// linger after their last page (agents/docs/data-model/refactor-plan.md, proposed-model.md §6).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { newsOf } from '../dev-api/news.mjs';
import { secretFromList } from '../secret-stores.mjs';
import {
  HUB_LINGER_MS, VPN_IDLE_EVERY_MS, VPN_BUSY_EVERY_MS, TOOLS_IDLE_EVERY_MS, TOOLS_BUSY_EVERY_MS, SECRET_STORES_HOLD_MS,
  vpnWatchEvery, toolsWatchEvery, hubReadIn, heldFor,
} from '../dev-api/hub-pace.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = (file) => fs.readFileSync(path.join(here, '..', file), 'utf8');
import { sharedVpnFor } from '../dev-api/shared-vpn.mjs';

const server = source('dev-api/server.mjs');
const sharedVpnSrc = source('dev-api/shared-vpn.mjs');

/** Server source from the line starting `from` up to (not including) the line starting `to`. */
function between(from, to) {
  const start = server.indexOf(from);
  const end = server.indexOf(to, start);

  assert.ok(start >= 0 && end > start, `${ from } .. ${ to }`);

  return server.slice(start, end);
}

/** One top-level function of server.mjs, from its first line to the `}` that closes it. */
function fnOf(head) {
  const start = server.indexOf(head);

  assert.ok(start >= 0, `${ head } is there`);

  return server.slice(start, server.indexOf('\n}\n', start) + 3);
}

const flush = async() => {
  for (let i = 0; i < 30; i++) {
    await Promise.resolve();
  }
};

/** A clock and timers that move only when told to. */
function fakeClock() {
  let now = 1_000_000;
  let id = 0;
  const timers = new Map();

  return {
    Date:         { now: () => now },
    setTimeout:   (fn, ms = 0) => {
      timers.set(++id, { at: now + ms, fn });

      return id;
    },
    clearTimeout: (t) => timers.delete(t),
    setImmediate: (fn) => {
      timers.set(++id, { at: now, fn });

      return id;
    },
    async advance(ms) {
      const until = now + ms;

      for (;;) {
        await flush();
        const [next] = [...timers].filter(([, t]) => t.at <= until).sort((a, b) => a[1].at - b[1].at);

        if (!next) {
          break;
        }
        timers.delete(next[0]);
        now = next[1].at;
        next[1].fn();
      }
      now = until;
      await flush();
    },
  };
}

// ── The adaptive floors ──────────────────────────────────────────────────────────────────────

test('/vpn is read every minute while it is off, settled or up, and every few seconds only while it moves', () => {
  for (const phase of ['off', 'need-login', 'down', 'failed', 'connected']) {
    assert.equal(vpnWatchEvery({ phase, asks: [], configured: true }), VPN_IDLE_EVERY_MS, phase);
  }
  for (const phase of ['starting', 'connecting', 'challenge', 'reconnecting']) {
    assert.equal(vpnWatchEvery({ phase, asks: [], configured: true }), VPN_BUSY_EVERY_MS, phase);
  }
  assert.equal(vpnWatchEvery({ phase: 'off', asks: [] }, true), VPN_BUSY_EVERY_MS, 'a login under way');
  assert.equal(vpnWatchEvery({ phase: 'need-login', asks: [{ who: 'w' }], configured: true }), VPN_IDLE_EVERY_MS,
    'an ask the person can answer: the login route publishes when they do');
  assert.equal(vpnWatchEvery({ phase: 'off', asks: [{ who: 'w' }], configured: false }), VPN_BUSY_EVERY_MS,
    'an ask waiting on Settings, which nothing here hears of');
  assert.equal(vpnWatchEvery({ phase: 'off', asks: [{ who: 'w' }], configured: null }), VPN_BUSY_EVERY_MS,
    'an ask while the store could not be read: read again as soon, not a minute on');
  assert.equal(vpnWatchEvery(undefined), VPN_IDLE_EVERY_MS, 'before the first answer');
  assert.ok(VPN_IDLE_EVERY_MS >= 60_000 && VPN_BUSY_EVERY_MS <= 5_000);
});

test('/tools/<ws> is read every minute unless a leased tool is coming up or going', () => {
  const browser = { kind: 'browser', running: true, ready: true, shared: true };
  const masterDown = { kind: 'rancher-master', running: true, ready: false, shared: true };
  const off = { kind: 'dev-server', running: false };

  assert.equal(toolsWatchEvery({ tools: [off, browser, masterDown] }), TOOLS_IDLE_EVERY_MS, 'shared tools never hold it down');
  assert.equal(toolsWatchEvery({ tools: [{ kind: 'dev-server', running: true, ready: true }] }), TOOLS_IDLE_EVERY_MS, 'up and ready');
  assert.equal(toolsWatchEvery({ tools: [{ kind: 'dev-server', running: true, ready: false }] }), TOOLS_BUSY_EVERY_MS, 'starting');
  assert.equal(toolsWatchEvery({ tools: [{ kind: 'storybook', running: true, ready: true, removing: true }] }), TOOLS_BUSY_EVERY_MS, 'draining');
  assert.equal(toolsWatchEvery({ tools: [{ kind: 'rancher', error: 'boom' }] }), TOOLS_IDLE_EVERY_MS, 'a failed read is not a reason to read faster');
  assert.equal(toolsWatchEvery(undefined), TOOLS_IDLE_EVERY_MS);
  assert.ok(TOOLS_IDLE_EVERY_MS >= 60_000 && TOOLS_BUSY_EVERY_MS <= 10_000);
});

test('a loop a page comes back to reads at once only when it is due or something was published meanwhile', () => {
  assert.equal(hubReadIn({ readAt: 1000, every: 60_000 }, 11_000), 50_000);
  assert.equal(hubReadIn({ readAt: 1000, every: 60_000 }, 61_000), 0);
  assert.equal(hubReadIn({ readAt: 1000, every: 60_000, stale: true }, 2_000), 0);
  assert.equal(hubReadIn({ readAt: 0, every: 60_000 }, 2_000), 0, 'never read');
});

// ── heldFor ──────────────────────────────────────────────────────────────────────────────────

test('heldFor loads once for every caller within the hold, and again after it', async() => {
  let t = 0;
  let loads = 0;
  const held = heldFor(30_000, async() => ++loads, () => t);

  assert.deepEqual(await Promise.all([held.get(), held.get(), held.get()]), [1, 1, 1], 'callers at once share one load');
  t = 29_999;
  assert.equal(await held.get(), 1);
  t = 30_000;
  assert.equal(await held.get(), 2);
  assert.equal(await held.get(true), 3, 'fresh loads now');
  assert.equal(loads, 3);
});

test('heldFor keeps no failure, and a forget is not undone by a load already on its way', async() => {
  let fail = true;
  let loads = 0;
  const failing = heldFor(30_000, async() => {
    loads++;
    if (fail) {
      throw new Error('apiserver');
    }

    return 'ok';
  }, () => 0);

  await assert.rejects(failing.get());
  fail = false;
  assert.equal(await failing.get(), 'ok', 'tried again');
  assert.equal(loads, 2);

  let release;
  let value = 'before the write';
  const slow = heldFor(30_000, () => {
    const read = value;

    return new Promise((resolve) => {
      release = () => resolve(read);
    });
  }, () => 0);
  const early = slow.get();

  await flush();
  slow.forget();
  value = 'after the write';
  release();
  assert.equal(await early, 'before the write', 'the caller that asked first gets what it asked for');
  const later = slow.get();

  await flush();
  release();
  assert.equal(await later, 'after the write', 'but it was not kept: the next caller loads again');
});

test('heldFor holds what this process wrote, without a load', async() => {
  let loads = 0;
  const held = heldFor(60_000, async() => {
    loads++;

    return { asks: [] };
  }, () => 0);

  held.put({ asks: [{ who: 'w' }] });
  assert.deepEqual(await held.get(), { asks: [{ who: 'w' }] });
  assert.equal(loads, 0);
});

// ── One secret-store LIST ────────────────────────────────────────────────────────────────────

/** secretStores and secretFromStores from server.mjs, over a fake apiserver. */
function secretReader(items) {
  const lists = [];
  // Up to the reader of GH_TOKEN for a workspace's environment, which is all dev-api reads it for
  // since step B1; the rule itself is secret-stores.mjs's, shared with external-services-api.
  const code = between('const secretStores = heldFor(', '/**\n * GH_TOKEN, for a workspace\'s environment');
  // Multi-user P2.4: a named owner's store is theirs (a person with no record here, nothing moved), and a read with no
  // person at all is phase 1's rule, counted.
  const people = {
    byOwner: async(owner) => ({ owner, names: [], record: false }), scope: () => ({ moved: () => false }), count: () => {},
  };
  const make = new Function('heldFor', 'SECRET_STORES_HOLD_MS', 'k8s', 'NAMESPACE', 'SECRET_KIND_LABEL', 'failure', 'secretFromList', 'people', 'personActing', 'PERSON_ID_STORE_SECRET',
    `${ code }\nreturn { secretFromStores, secretStores };`);
  let t = 0;
  const reader = make((ms, load) => heldFor(ms, load, () => t), SECRET_STORES_HOLD_MS, async(p) => {
    lists.push(p);

    return { items };
  }, 'dev-system', 'dev.rancher.io/kind', (status, message) => Object.assign(new Error(message), { status }), secretFromList, people, async() => null, 'secrets');

  return {
    lists, ...reader, at: (ms) => {
      t = ms;
    },
  };
}

test('every key and every caller is answered from one LIST of the stores, held for 30 s', async() => {
  const b64 = (s) => Buffer.from(s).toString('base64');
  const r = secretReader([{ metadata: { name: 'dev-secrets-alice' }, data: { GH_TOKEN: b64('gh'), JIRA_TOKEN: b64('jira'), VPN_USERNAME: b64('al') } }]);

  for (const key of ['GH_TOKEN', 'JIRA_TOKEN', 'CONFLUENCE_TOKEN', 'VPN_USERNAME', 'VPN_PASSWORD', 'VPN_CA', 'VPN_TLS_AUTH', 'GIT_NAME']) {
    await r.secretFromStores(key, 'alice');
  }
  assert.equal(await r.secretFromStores('GH_TOKEN', 'alice'), 'gh');
  // Multi-user R2 (P2.15, I5): a read naming nobody is not given the only store, and reads no store at all.
  assert.equal(await r.secretFromStores('JIRA_TOKEN'), '');
  assert.equal(r.lists.length, 1, 'one LIST for all of them');
  assert.match(r.lists[0], /\/api\/v1\/namespaces\/dev-system\/secrets\?labelSelector=dev\.rancher\.io\/kind%3Dsecrets/);

  r.at(SECRET_STORES_HOLD_MS);
  await r.secretFromStores('GH_TOKEN', 'alice');
  assert.equal(r.lists.length, 2, 'and again once the hold is up');

  r.secretStores.forget();
  await r.secretFromStores('VPN_CA', 'alice');
  assert.equal(r.lists.length, 3, 'a forget reads the stores again');
});

test('the wiring: the readers share secretStores, and the VPN login forgets it first', () => {
  assert.doesNotMatch(fnOf('async function secretFromStores('), /k8s\(/, 'no LIST of its own');
  assert.ok(!server.includes('vpnSecretsHeld') && !sharedVpnSrc.includes('vpnSecretsHeld'), 'the per-caller VPN hold went with it');
  assert.match(sharedVpnSrc, /async function vpnSecrets\([\s\S]*?if \(fresh\) \{\n\s*forgetSecretStores\(\);/);
  assert.match(server, /forgetSecretStores:\s*\(\) => secretStores\.forget\(\)/);
  assert.match(sharedVpnSrc, /async function vpnLogin\([\s\S]*?await vpnSecrets\(await secretOwnerOf\(req\), true\)/);
});

// ── /vpn ─────────────────────────────────────────────────────────────────────────────────────

/** vpnDoc, vpnWriteDoc and vpnChanged from shared-vpn.mjs, over a fake ConfigMap and hub. */
function vpnDocs(stored) {
  const reads = [];
  const writes = [];
  const pushes = [];
  let cm = stored;
  const vpn = sharedVpnFor({
    k8s:                async() => {
      throw Object.assign(new Error('404'), { status: 404 });
    },
    namespace:          'dev-system',
    applyObject:        async() => {},
    readDoc:            async(name, key) => {
      reads.push(`${ name }/${ key }`);

      return cm;
    },
    writeDoc:           async(name, key, doc) => {
      cm = doc;
      writes.push(doc);
    },
    heldFor,
    failure:            (status, message) => Object.assign(new Error(message), { status }),
    hubPublish:         (t) => pushes.push(['/vpn', '/tools/w', '/registrar'].filter((p) => t(p, p))),
    secretFromStores:   async() => '',
    forgetSecretStores: () => {},
    callerOf:           async() => ({}),
    personOf:           async() => null,
    secretOwnerOf:      async() => '',
  });

  return {
    reads,
    writes,
    pushes,
    vpnDoc:      vpn.vpnDoc,
    vpnWriteDoc: vpn.vpnWriteDoc,
    loggingIn:   () => (vpn.isLoggingIn() ? 1 : 0),
  };
}

test('vpn.json is read once and then held; a write keeps what it wrote and publishes /vpn', async() => {
  const now = new Date().toISOString();
  const old = new Date(Date.now() - 2 * 60 * 60_000).toISOString();
  const v = vpnDocs({ asks: [{ who: 'a', at: now }, { who: 'lapsed', at: old }], dismissedAt: '' });

  assert.deepEqual((await v.vpnDoc()).asks.map((a) => a.who), ['a'], 'a lapsed ask is not one');
  await v.vpnDoc();
  await v.vpnDoc();
  assert.deepEqual(v.reads, ['dev-vpn-state/vpn.json'], 'one read');

  await v.vpnWriteDoc({ asks: [], dismissedAt: now });
  assert.deepEqual(v.writes, [{ asks: [], dismissedAt: now }]);
  assert.deepEqual(v.pushes, [['/vpn']], 'published, and only /vpn');
  assert.equal((await v.vpnDoc()).dismissedAt, now, 'read back from memory');
  assert.equal(v.reads.length, 1);
  assert.equal(v.loggingIn(), 0);
});

test('the wiring: every write of vpn.json goes through vpnWriteDoc, and logins and logouts publish', () => {
  assert.equal((server + sharedVpnSrc).split('writeDoc(VPN_DOC, VPN_DOC_KEY').length - 1, 1, 'only inside vpnWriteDoc');
  assert.match(sharedVpnSrc, /async function vpnRequest\([\s\S]*?await vpnWriteDoc\(\{ \.\.\.doc, asks: /);
  assert.match(server, /\['POST', \/\^\\\/vpn\\\/dismiss\$\/, async\(\) => \{\n\s*const doc = await vpnDoc\(\);\n\n\s*await vpnWriteDoc\(/);
  assert.match(server, /\['POST', \/\^\\\/vpn\\\/logout\$\/, async\(\) => \{\n\s*try \{\n\s*return await vpnControl\('POST', '\/logout'\);\n\s*\} finally \{\n\s*vpnChanged\(\);/);

  assert.match(sharedVpnSrc, /vpnLoggingIn\+\+;\n\s*vpnChanged\(\);\n\s*try \{/, 'said as it starts');
  assert.match(sharedVpnSrc, /\} finally \{\n\s*vpnLoggingIn--;\n\s*vpnChanged\(\);/, 'and as it ends, however it ends');
  assert.match(sharedVpnSrc, /await vpnWriteDoc\(\{\n\s*\.\.\.doc, asks: \[\], dismissedAt: '', lastLogin:/);
  assert.match(server, /\[\/\^\\\/vpn\$\/, \(status\) => vpnWatchEvery\(status, sharedVpn\.isLoggingIn\(\)\)\],/, 'its floor is adaptive');
});

test('/vpn: a secret store that could not be read is not known rather than four keys missing; the pod\'s own note while it answers', async() => {
  const status = ({ secrets, live }) => {
    const vpn = sharedVpnFor({
      k8s:                async(p) => (p.includes('/deployments/') ? { kind: 'Deployment' } : null),
      namespace:          'dev-system',
      applyObject:        async() => {},
      readDoc:            async() => ({ asks: [{ who: 'w', at: '2026-11-17T00:00:00.000Z' }], dismissedAt: '' }),
      writeDoc:           async() => {},
      heldFor,
      now:                () => Date.parse('2026-11-17T00:01:00.000Z'),
      failure:            (code, message) => Object.assign(new Error(message), { status: code }),
      hubPublish:         () => {},
      secretFromStores:   async(key) => {
        const got = await secrets();
        const map = {
          VPN_REMOTE: got.remote ?? 'vpn.example.com 1194', VPN_USERNAME: got.username, VPN_PASSWORD: got.password, VPN_CA: got.ca, VPN_TLS_AUTH: got.ta,
        };

        return map[key] || '';
      },
      forgetSecretStores: () => {},
      callerOf:           async() => ({}),
      personOf:           async() => null,
      secretOwnerOf:      async() => '',
      fetch:              async() => {
        if (!live) {
          throw new Error('no pod');
        }

        return { ok: true, status: 200, json: async() => live };
      },
    });

    return vpn.vpnStatus();
  };
  const all = async() => ({
    username: 'u', password: 'p', ca: 'c', ta: 't',
  });

  const unread = await status({ secrets: async() => Promise.reject(new Error('500 from /api/v1/namespaces/dev-system/secrets')), live: { phase: 'need-login', note: '' } });

  assert.equal(unread.configured, null, 'not known');
  assert.deepEqual(unread.missing, [], 'and nothing named missing: the keys may well be there');
  assert.match(unread.secretsUnread, /500 from/);
  assert.equal(unread.note, '', 'the pod answered, so its word stands, empty or not');
  assert.equal(vpnWatchEvery(unread), VPN_BUSY_EVERY_MS, 'and read again as soon');

  const some = await status({ secrets: async() => ({ username: 'u', password: '', ca: 'c', ta: '' }), live: { phase: 'need-login', note: 'n' } });

  assert.equal(some.configured, false);
  assert.deepEqual(some.missing, ['VPN_PASSWORD', 'VPN_TLS_AUTH']);
  assert.ok(!('secretsUnread' in some));

  const up = await status({ secrets: all, live: { phase: 'connected', note: '', since: 's' } });

  assert.equal(up.configured, true);
  assert.equal(up.note, '', 'connected: no "Not started" from the fallback');
  assert.equal((await status({ secrets: all, live: null })).note, 'The VPN pod is starting.', 'no pod answering, a Deployment there');

  // The login reads the store fresh, and a store it cannot read is said as that - never "set them in Settings".
  const login = sharedVpnSrc.slice(sharedVpnSrc.indexOf('async function vpnLogin('));
  const secretsFn = sharedVpnSrc.slice(sharedVpnSrc.indexOf('async function vpnSecrets('), sharedVpnSrc.indexOf('async function vpnDoc('));

  assert.match(login, /await vpnSecrets\(await secretOwnerOf\(req\), true\)\.catch\(\(e\) => \{\n\s*throw failure\(Number\(e\?\.status\) === 409 \? 409 : 503, `Your secret store could not be read/);
  assert.doesNotMatch(secretsFn, /\.catch\(/, 'a failed read is not an empty key');
});

// ── /tools/<ws> and rancher-master ───────────────────────────────────────────────────────────

test('the wiring: start, renew, stop and the reaper publish the workspace\'s /tools; its floor is adaptive', () => {
  assert.match(fnOf('function toolsMoved('), /hubPublish\(\(p\) => \(workspace \? p === `\/tools\/\$\{ workspace \}` : p\.startsWith\('\/tools\/'\)\)\);/);
  assert.equal(fnOf('async function startTool(').split('renderTool(workspace, kind, app, owner, body).finally(() => toolsMoved(workspace))').length - 1, 2,
    'both ways in, whether it applied or not');
  assert.match(fnOf('async function renewTool('), /method: 'PATCH',[\s\S]*\}\);\n\s*toolsMoved\(workspace\);/);
  assert.match(fnOf('async function stopTool('), /method: 'DELETE' \}\)[\s\S]*\}\);\n\s*toolsMoved\(workspace\);/);
  assert.match(fnOf('async function reapTools('), /if \(owner\) \{\n\s*toolsMoved\(owner\);/);
  assert.match(server, /\[\/\^\\\/tools\\\/\[a-z0-9-\]\+\$\/, toolsWatchEvery\],/);
});

test('rancher-master is held for 30 s for the /tools reads, and forgotten when the Tools page moves it', () => {
  assert.match(server, /const rancherMasterHeld = heldFor\(RANCHER_MASTER_HOLD_MS, \(\) => rancherMasterNow\(\)\);/);
  assert.match(fnOf('function rancherMaster('), /return rancherMasterHeld\.get\(\);/);
  assert.match(server, /\['GET', \/\^\\\/rancher-master\$\/, async\(\) => rancherMasterHeld\.get\(true\), 'p'\],/,
    'but the Tools page reads it fresh: pause and pin change on the master\'s own cluster, out of dev-api\'s sight');
  for (const verb of ['PUT', 'DELETE']) {
    const at = server.indexOf(`['${ verb }', /^\\/rancher-master$/`);
    const route = server.slice(at, server.indexOf('}],', at));

    assert.match(route, /rancherMasterHeld\.forget\(\);\n\s*toolsMoved\(\);/, verb);
  }
});

// ── The hub: adaptive floors and the linger ─────────────────────────────────────────────────

/** The hub from server.mjs - pump, hubPublish, join, leave - over fake routes and a fake clock. */
function hub(answers) {
  const clock = fakeClock();
  const reads = [];
  const code = between('/** How often a page may ask for the same path, at most', '/**\n * The same hub over a plain HTTP response');
  const routes = Object.keys(answers).map((p) => ['GET', new RegExp(`^${ p.replace(/\//g, '\\/') }$`), async() => {
    reads.push(p);

    return answers[p]();
  }]);
  const WATCHABLE = [
    [/^\/vpn$/, (status) => vpnWatchEvery(status, false)],
    [/^\/fixed$/, 3_000],
  ];
  const make = new Function(
    'WATCHABLE', 'routes', 'callerRequest', 'partsPersonOf', 'outboundCalls', 'shapeOf', 'newsOf', 'HUB_LINGER_MS', 'hubReadIn',
    'Date', 'setTimeout', 'clearTimeout', 'setImmediate',
    `${ code }\nreturn { join, leave, hubPublish, watches };`,
  );
  const api = make(
    WATCHABLE, routes, { run: (req, fn) => fn() }, async() => {}, { count() {} }, (p) => p, newsOf, HUB_LINGER_MS, hubReadIn,
    clock.Date, clock.setTimeout, clock.clearTimeout, clock.setImmediate,
  );
  const page = (owner = '') => {
    const frames = [];

    return {
      req: {}, owner, topics: new Set(), frames, send: (text) => frames.push(JSON.parse(text)),
    };
  };

  return {
    ...api, clock, reads, page,
  };
}

test('a watch reads on the floor its last answer sets: a minute while the VPN is off, seconds while it connects', async() => {
  let phase = 'off';
  const h = hub({ '/vpn': () => ({ phase, asks: [], configured: true }) });
  const p = h.page();

  h.join(p, '/vpn');
  await h.clock.advance(0);
  assert.equal(h.reads.length, 1, 'read when first watched');
  assert.equal(p.frames.length, 1);

  await h.clock.advance(VPN_IDLE_EVERY_MS - 1);
  assert.equal(h.reads.length, 1, 'nothing for a minute while it is off');
  await h.clock.advance(1);
  assert.equal(h.reads.length, 2);

  phase = 'connecting';
  h.hubPublish((x) => x === '/vpn');
  await h.clock.advance(0);
  assert.equal(h.reads.length, 3, 'a publish reads at once');
  assert.equal(p.frames.at(-1).d.phase, 'connecting');
  await h.clock.advance(VPN_BUSY_EVERY_MS * 3);
  assert.equal(h.reads.length, 6, 'every few seconds while it moves');

  phase = 'connected';
  await h.clock.advance(VPN_BUSY_EVERY_MS);
  assert.equal(p.frames.at(-1).d.phase, 'connected');
  const settled = h.reads.length;

  await h.clock.advance(VPN_IDLE_EVERY_MS - 1);
  assert.equal(h.reads.length, settled, 'and back to the minute once it has settled');
});

test('a loop lingers after its last page: a page back within 30 s gets the answer without a read', async() => {
  const h = hub({ '/fixed': () => ({ n: 1 }), '/vpn': () => ({ phase: 'off', asks: [] }) });
  const first = h.page();

  h.join(first, '/vpn');
  await h.clock.advance(0);
  assert.equal(h.reads.length, 1);
  h.leave(first, '\u0000/vpn');
  await h.clock.advance(5_000);

  const back = h.page();

  h.join(back, '/vpn');
  await h.clock.advance(0);
  assert.equal(h.reads.length, 1, 'no read on the way back in');
  assert.deepEqual(back.frames.map((f) => f.d.phase), ['off'], 'the frame it had, at once');
  await h.clock.advance(VPN_IDLE_EVERY_MS - 5_000 - 1);
  assert.equal(h.reads.length, 1, 'and the floor still counts from the last read');
  await h.clock.advance(1);
  assert.equal(h.reads.length, 2);
});

test('a lingering loop does not read for nobody, reads at once for a page that comes back to a published change, and goes after 30 s', async() => {
  const h = hub({ '/fixed': () => ({ n: 1 }) });
  const first = h.page();

  h.join(first, '/fixed');
  await h.clock.advance(0);
  h.leave(first, '\u0000/fixed');
  await h.clock.advance(10_000);
  assert.equal(h.reads.length, 1, 'no reads while nobody watches');

  h.hubPublish((p) => p === '/fixed');
  await h.clock.advance(0);
  assert.equal(h.reads.length, 1, 'a publish with nobody to tell waits');

  const back = h.page();

  h.join(back, '/fixed');
  await h.clock.advance(0);
  assert.equal(h.reads.length, 2, 'and is read when a page comes back');

  h.leave(back, '\u0000/fixed');
  await h.clock.advance(HUB_LINGER_MS - 1);
  assert.equal(h.watches.size, 1, 'still lingering');
  await h.clock.advance(1);
  assert.equal(h.watches.size, 0, 'gone after the linger');

  const again = h.page();

  h.join(again, '/fixed');
  await h.clock.advance(0);
  assert.equal(h.reads.length, 3, 'a new loop reads at once, as it always did');
});
