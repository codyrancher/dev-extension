// Any Workbench page with something waiting for the person on it, run for real (multiuser-p3-page-rig.mjs): dev-api
// answers by its own route table and its own guard's rule, and pushes on its hub what has moved. Not a test file:
// person-bell.test.mjs runs it, one child process per scenario.
//
//   node --no-warnings person-bell-rig.mjs '<scenario JSON>'
//
// Scenario, beside the page rig's own: `is` (person; admin; none: nobody gave them access; first: they set Workbench up,
// have its first agent and are no administrator any more), `asks` (what waits, of `author`, `browser`, `vpn` and `figma`,
// the newest last, and `share`: somebody shared their workspaces with them), `token` (a GitHub token of theirs is saved),
// `saved` (what else is, by its key), `lab` (Settings shows the SUSE lab's connections, the VPN's among them), `hub` (false: no socket opens, so the page reads on its own beat) and
// `steps`, what is waited for (page-rig-wait.mjs), one after another. A step is `'ask'` (now it is asked, and not from the
// start) or an object: `text` and `bell` (a pattern each, for one look at the page), `saved` (a key) and `asked` (the
// paths the page follows). The page is quiet at the end. A step that never came is one of the page's errors, and
// `out.before` is how many calls it had made when it was asked.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { pageRoutesTables } from './mu-p3-page-routes.mjs';
import { credentialAskList } from '../dev-api/credential-asks.mjs';
import { AGENT_GATE_SAID } from '../dev-api/agent-gate.mjs';
import { membersRecordNotify } from '../dev-api/members.mjs';
import { routeGuardParse, routeGuardRule } from '../dev-api/route-guard.mjs';
import { pageRigWaits } from './page-rig-wait.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const scenario = {
  is: 'person', asks: [], steps: [], token: true, hub: true, path: '/dashboard/dev/c/_/strata', managementMs: 200, textMax: 4000, ...JSON.parse(process.argv[2] || '{}'), runMs: 0,
};
const ME = 'local---u-rigb';
const T0 = Date.now();
const admin = scenario.is === 'admin';
const first = scenario.is === 'first';
const caller = {
  class: 'person', admin, user: ['person', 'first'].includes(scenario.is), username: 'u-rigb', userId: 'u-rigb', names: [ME],
};

process.argv[2] = JSON.stringify({ ...scenario, admin });

const ROUTES = pageRoutesTables(fs.readFileSync(path.join(here, '..', 'dev-api', 'server.mjs'), 'utf8'));
const started = new Date(T0).toISOString();
let askedAt = scenario.steps.includes('ask') ? '' : started;
const waiting = (what) => !!askedAt && scenario.asks.includes(what);
const store = { ...(scenario.token ? { GH_TOKEN: 'example' } : {}), ...(scenario.saved || {}) };

/** Kept in dev-api for everybody; each person is told their own. */
const kept = () => scenario.asks.filter((what) => !['browser', 'share'].includes(what) && waiting(what)).map((service) => ({
  service, owner: ME, reason: `lte-issue-101 needs ${ service }.`, from: 'lte-issue-101', at: askedAt,
})).concat({
  service: 'jira', owner: 'local---u-alex', reason: 'Somebody else\'s.', from: 'lte-issue-7', at: started,
});

/** What Alex did about them, as dev-api tells it. */
const shares = () => (waiting('share') ? [membersRecordNotify({
  owner: 'local---u-alex', ownerName: 'Alex Chen', memberUserId: 'u-rigb', action: 'added', toRole: 'viewer', at: askedAt,
}).item] : []);

/** dev-api's own decision on `method route` for this person; null when it answers. */
function refused(method, route) {
  const found = ROUTES.find((r) => r.method === method && r.re.test(route));
  const parsed = routeGuardParse(found?.cls) || routeGuardParse('p');
  const decision = routeGuardRule(caller, parsed, parsed.object ? { exists: true, owner: ME } : null, { method, pathname: route, shareRole: '' });

  if (!decision.pass) {
    return [decision.status, { ...decision.body, answeredBy: 'dev-api' }];
  }
  // The first agent's browser is behind its gate (agent-gate.mjs), whatever the route's class is.
  return first && route.startsWith('/github/signin') ? [403, { error: AGENT_GATE_SAID.no, answeredBy: 'dev-api' }] : null;
}

const tour = {
  id: 'release-0-0-0', title: 'What is new', steps: [],
};

/** What dev-api says at `route` to a person its guard let in. */
function devApi(method, route, body) {
  if (route === '/me/secrets' && method === 'PATCH') {
    Object.assign(store, JSON.parse(body).data);

    return { copies: [] };
  }
  // GitHub is read with the person's own token.
  if (route === '/github/read' && !store.GH_TOKEN) {
    return { status: 400, error: 'No GitHub token is saved.' };
  }

  return {
    '/me':              () => ({ owner: ME, userId: 'u-rigb', name: 'Sam Lee', agentPod: first ? 'dev-agents/agent' : 'dev-u-rigb/agent', adopted: first, moved: ['login', 'credential', 'secrets', 'prefs', 'conversations'] }),
    '/me/agent':        () => ({ state: first ? 'refused' : 'running', owner: ME, pod: first ? 'dev-agents/agent' : 'dev-u-rigb/agent', adopted: first }),
    '/access/check':    () => ({ authenticated: true, allowed: caller.admin || caller.user, access: caller.admin || caller.user, admin, userId: 'u-rigb', owner: ME, removed: false }),
    '/secrets/asks':    () => credentialAskList(kept(), Date.now(), [ME]),
    '/github/signin':   () => ({ signedIn: false, login: '', reachable: true, detail: '', asks: waiting('browser') ? [{ who: 'lte-issue-101', reason: 'a recording', at: askedAt }] : [] }),
    '/vpn':             () => (admin ? { phase: 'need-login', asks: waiting('vpn') ? [{ who: 'lte-issue-101', reason: 'the lab', at: askedAt }] : [] } : { phase: 'unavailable', adminOnly: true, asks: [] }),
    '/members/notifications': () => ({ items: shares(), unreadCount: shares().length }),
    '/assistant':       () => ({ messages: [] }),
    '/tours':           () => [tour],
    '/settings':        () => (scenario.lab ? { suseLab: 'on' } : {}),
    '/github/read':     () => ({ login: 'sam', name: 'Sam Lee', id: 7 }),
    '/registrar':       () => ({ rev: 1, changedAt: started, checkedAt: started, workspaces: [] }),
    '/workspaces':      () => ({ workspaces: [] }),
    '/workspaces/setup': () => ({ setups: [] }),
    '/conversations':   () => ({ ok: true, watchedAt: started, conversations: [] }),
    '/tools':           () => ({ tools: [] }),
    '/capacity':        () => ({ level: 'ok', line: [] }),
    '/strata/labels':   () => [],
    '/strata/notes':    () => [],
    '/skills':          () => ({ skills: [] }),
  }[route]?.() ?? (route.startsWith('/agents-api/') ? { ok: true, version: 3, text: '' } : {});
}

let outside = {};

globalThis.pageRigWorld = {
  ready({ window, out }) {
    outside = Object.assign(out, { held: [], looks: [], before: 0 });
    window.CSS = { escape: String };
    globalThis.CSS = window.CSS;
    globalThis.pageRigHeld = (method, url, via = 'fetch') => out.held.push({ at: Date.now() - T0, method, where: String(url).replace(/^[a-z]+:\/\/[^/]+/i, ''), via });
    // At each change of the document, so that what is gone again within a moment is seen too.
    new window.MutationObserver(() => {
      const look = {
        text: String(window.document.body.textContent || '').replace(/\s+/g, ' ').trim(),
        bell: window.document.querySelector('[data-testid="dev-inbox-bell"]')?.getAttribute('aria-label') || '',
      };
      const was = out.looks.at(-1);

      if (was?.text !== look.text || was.bell !== look.bell) {
        out.looks.push(look);
      }
    }).observe(window.document, {
      childList: true, subtree: true, characterData: true, attributes: true,
    });
  },

  answer(method, call) {
    if (call.kind === 'dev-api') {
      const said = refused(method, call.route) || [200, devApi(method, call.route, call.body)];

      return said[1]?.status === 400 ? [400, { ...said[1], answeredBy: 'dev-api' }] : said;
    }
    // Their own namespace is theirs to read: the secret store is in it.
    if (/\/v1\/secrets\/dev-u-[^/]+\//.test(call.where)) {
      return [200, { data: Object.fromEntries(Object.entries(store).map(([key, value]) => [key, Buffer.from(String(value)).toString('base64')])) }];
    }

    return null;
  },

  // Rancher's own socket opens for anybody signed in; `hub: false` is a chain that carries none of dev-api's.
  socket: (call) => (call.kind === 'dev-api' && !scenario.hub ? 502 : 0),

  /** A path's value as the hub sends it on a subscription, or its refusal, and again each time it moved. */
  pushed(paths, send) {
    for (const at of paths) {
      const route = at.split('?')[0];
      const no = refused('GET', route);
      let was = '';
      const tell = () => {
        const text = JSON.stringify(no ? { t: at, e: no[1].error } : { t: at, d: devApi('GET', route) });

        if (text !== was) {
          was = text;
          send(text);
        }
      };

      tell();
      if (!no) {
        setInterval(tell, 50);
      }
    }
  },

  async done({ window }) {
    const { found, settled } = pageRigWaits({ window, out: outside });
    // Where in what was shown the step before was met: the next one is met there or later.
    let from = 0;

    for (const step of scenario.steps) {
      if (step === 'ask') {
        await settled();
        askedAt = new Date().toISOString();
        outside.before = outside.calls.length;
        from = outside.looks.length;
        continue;
      }
      const shown = (look) => new RegExp(step.text || '').test(look.text) && new RegExp(step.bell || '').test(look.bell);
      const met = () => {
        const at = outside.looks.findIndex((look, i) => i >= from && shown(look));

        return at >= 0 && (!step.saved || !!store[step.saved]) && (step.asked || []).every((route) => outside.calls.some((c) => c.route === route)) ? { at } : null;
      };
      const here = await found(met, `never came: ${ JSON.stringify(step) }`);

      if (!here) {
        break;
      }
      from = here.at;
    }
    await settled();
    outside.store = { ...store };
  },
};

await import('./multiuser-p3-page-rig.mjs');
