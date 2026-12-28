// Shared node-level VPN pod lifecycle, controller RPC, state document, and login flow.
// Extracted from dev-api/server.mjs so it can be unit-tested and bundled cleanly via server-bundle.mjs.

import netSharedVpn from 'node:net';
import cryptoSharedVpn from 'node:crypto';
import {
  VPN_NAME, VPN_CONTROL_PORT, vpnObjects, vpnRemotes, vpnProbe,
} from '../vpn-pod.mjs';

export const VPN_DOC = 'dev-vpn-state';
export const VPN_DOC_KEY = 'vpn.json';
/** An ask waits this long for a login before it lapses and stops prompting. */
export const VPN_ASK_MS = 60 * 60_000;
export const VPN_SECRETS = {
  remote: 'VPN_REMOTE', username: 'VPN_USERNAME', password: 'VPN_PASSWORD', ca: 'VPN_CA', ta: 'VPN_TLS_AUTH',
};
/**
 * vpn.json, held: dev-api is the only thing that writes it, and it keeps what it wrote (vpnWriteDoc).
 * Read again after VPN_DOC_HOLD_MS for an ask taken by the other dev-api while two overlap during
 * a publish.
 */
export const VPN_DOC_HOLD_MS = 5 * 60_000;

/** The secret store's keys a login needs and it does not hold. */
export function vpnMissing(secrets) {
  return Object.entries(VPN_SECRETS)
    .filter(([name]) => !secrets[name] || (name === 'remote' && !vpnRemotes(secrets[name]).length))
    .map(([, key]) => key);
}

/** Shared VPN pod store & controller helpers. */
export function sharedVpnFor({
  k8s,
  namespace,
  applyObject,
  readDoc,
  writeDoc,
  heldFor,
  failure,
  hubPublish,
  secretFromStores,
  forgetSecretStores,
  callerOf,
  personOf,
  secretOwnerOf,
  onConnected = () => {},
  fetch: fetchFn = globalThis.fetch,
  net: netApi = netSharedVpn,
  crypto: cryptoApi = cryptoSharedVpn,
  now = () => Date.now(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  loginPollAttempts = 45,
  loginPollMs = 2_000,
  requestPollMs = 5_000,
}) {
  let vpnTokenHeld = '';
  let vpnAppliedAt = 0;
  /** Logins under way here: while there is one, /vpn is read on its short floor (vpnWatchEvery). */
  let vpnLoggingIn = 0;
  const vpnDocHeld = heldFor(VPN_DOC_HOLD_MS, () => readDoc(VPN_DOC, VPN_DOC_KEY));

  /**
   * A lab machine to knock on (VPN_PROBE in the secret store, host:port): whether the lab answers from here, by
   * whatever route. The node's egress is every pod's, so another way in (the person's desktop VPN, while the
   * cluster's node runs on that desktop) reaches it too - and then nobody needs to be asked to log in to this one.
   * With no probe set, the lab is never taken to answer by another route.
   */
  async function labAnswers(person, timeoutMs = 3_000) {
    const probe = vpnProbe(await secretFromStores('VPN_PROBE', String(person?.owner || '')).catch(() => ''));

    if (!probe) {
      return false;
    }

    return new Promise((resolve) => {
      const socket = netApi.connect(probe.port, probe.host);
      const done = (ok) => {
        socket.destroy();
        resolve(ok);
      };

      socket.setTimeout(timeoutMs, () => done(false));
      socket.once('connect', () => done(true));
      socket.once('error', () => done(false));
    });
  }

  /** dev-api's token for the pod's controller: in its Secret, or made now. */
  async function vpnToken() {
    if (!vpnTokenHeld) {
      // Only a Secret that is not there gets a new token: one written over a token that could not be read just then shuts the running pod out.
      const secret = await k8s(`/api/v1/namespaces/${ namespace }/secrets/${ VPN_NAME }-token`).catch((e) => (e?.status === 404 ? null : Promise.reject(e)));

      vpnTokenHeld = secret?.data?.token ? Buffer.from(secret.data.token, 'base64').toString('utf8') : cryptoApi.randomBytes(24).toString('hex');
    }

    return vpnTokenHeld;
  }

  /** The pod, its files, its token and its Service, made or brought up to date; at most every ten minutes. */
  async function ensureVpnPod(force = false) {
    if (!force && now() - vpnAppliedAt < 10 * 60_000) {
      return;
    }
    const token = await vpnToken();

    for (const object of vpnObjects({ namespace, token })) {
      await applyObject(object);
    }
    vpnAppliedAt = now();
  }

  /** A call to the pod's controller, which only dev-api's token opens. */
  async function vpnControl(method, route, body = null, timeoutMs = 8_000) {
    const response = await fetchFn(`http://${ VPN_NAME }.${ namespace }.svc:${ VPN_CONTROL_PORT }${ route }`, {
      method,
      headers: { authorization: `Bearer ${ await vpnToken() }`, 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal:  AbortSignal.timeout(timeoutMs),
    });
    const answer = await response.json().catch(() => ({}));

    if (!response.ok) {
      throw failure(response.status === 400 ? 400 : 502, answer.error || `The VPN pod answered ${ response.status }.`);
    }

    return answer;
  }

  /**
   * The four from the secret store: the login needs all of them. A store that could not be read throws
   * rather than reading as four empty keys - "set them in Settings" for keys that are there sent the person
   * to a page with nothing to fix, and kept the login prompt from offering the code field at all.
   */
  async function vpnSecrets(caller = '', fresh = false) {
    if (fresh) {
      forgetSecretStores();
    }
    const out = {};

    for (const [name, key] of Object.entries(VPN_SECRETS)) {
      out[name] = await secretFromStores(key, caller);
    }

    return out;
  }

  async function vpnDoc() {
    const doc = (await vpnDocHeld.get().catch(() => null)) || {};
    const asks = (Array.isArray(doc.asks) ? doc.asks : []).filter((a) => now() - (Date.parse(a.at) || 0) < VPN_ASK_MS);

    return { ...doc, asks };
  }

  /** /vpn has moved: the pages watching it read it now rather than at its floor. */
  function vpnChanged() {
    hubPublish((p) => p === '/vpn');
  }

  /** Write vpn.json, keep it, and tell the pages watching /vpn. */
  async function vpnWriteDoc(doc) {
    await writeDoc(VPN_DOC, VPN_DOC_KEY, doc);
    vpnDocHeld.put(doc);
    vpnChanged();
  }

  /**
   * Where the VPN is: the controller's state when the pod answers, `starting` while it is being made,
   * `off` when there is none; the asks still waiting, and whether a login could be made at all. The tunnel is the
   * node's (one per node until phase 4); `configured` and `missing` are `person`'s own keys (P2.12), else the acting one's.
   */
  async function vpnStatus(person = null) {
    const [doc, secrets] = await Promise.all([vpnDoc(), vpnSecrets(String(person?.owner || '')).catch((e) => ({ unread: String(e?.message || e) }))]);
    const live = await vpnControl('GET', '/status', null, 3_000).catch(() => null);
    const deployment = live ? null : await k8s(`/apis/apps/v1/namespaces/${ namespace }/deployments/${ VPN_NAME }`).catch(() => null);
    const phase = live?.phase || (deployment ? 'starting' : 'off');
    const connected = phase === 'connected';
    const missing = secrets.unread ? [] : vpnMissing(secrets);

    return {
      phase,
      // The pod's own word whenever it answers; the guesses below are only for a pod that does not.
      note:       live ? live.note || '' : deployment ? 'The VPN pod is starting.' : 'Not started: the first ask or login starts it.',
      since:      live?.since || '',
      address:    live?.address || '',
      server:     live?.server || '',
      // null when the store could not be read just now: not known, and a login reads it again.
      configured: secrets.unread ? null : !missing.length,
      missing,
      ...(secrets.unread ? { secretsUnread: secrets.unread } : {}),
      // An ask is news only while the tunnel is down, and only if it came after the last "not now".
      asks:       connected ? [] : doc.asks.filter((a) => !doc.dismissedAt || a.at > doc.dismissedAt),
      lastLogin:  doc.lastLogin || null,
      log:        (live?.log || []).slice(-12),
    };
  }

  /** Something wants the lab: remembered, so the person is asked to log in, unless it is already up. */
  async function vpnRequest(req, body = {}, waitSeconds = 0) {
    const caller = await callerOf(req);
    const who = caller.workspace || String(body.from || '').slice(0, 80) || 'something on the cluster';
    const person = await personOf(req);
    let status = await vpnStatus(person);

    if (status.phase === 'connected') {
      return { connected: true, since: status.since, note: `The VPN is up (since ${ status.since }): the lab is reachable from every pod.` };
    }
    if (await labAnswers(person)) {
      return { connected: true, via: 'another route', note: 'The lab already answers from here (another VPN is up), so nobody was asked to log in.' };
    }
    await ensureVpnPod().catch(() => {});
    const doc = await vpnDoc();
    const ask = { who, reason: String(body.reason || '').slice(0, 200), at: new Date(now()).toISOString() };

    await vpnWriteDoc({ ...doc, asks: [...doc.asks.filter((a) => a.who !== who), ask] });
    const until = now() + Math.min(Math.max(Number(waitSeconds) || 0, 0), 600) * 1000;

    while (now() < until) {
      await sleep(requestPollMs);
      status = await vpnStatus(person);
      if (status.phase === 'connected') {
        return { connected: true, since: status.since, note: 'The person logged in: the VPN is up, and the lab is reachable from every pod.' };
      }
    }

    return {
      connected: false,
      waiting:   true,
      note:      status.configured === false
        ? `The VPN is down and cannot be logged in to yet: ${ status.missing.join(', ') } ${ status.missing.length === 1 ? 'is' : 'are' } not in the secret store yet. The person has been asked to connect a VPN.`
        : 'The VPN is down. The person has been asked to log in on the dashboard; ask again (or pass ?wait=) once they have.',
    };
  }

  /** The person's login: their stored username, password and profile, and the code they typed now. */
  async function vpnLogin(req, body = {}) {
    const otp = String(body.otp || '').trim();

    if (!/^[0-9A-Za-z]{4,12}$/.test(otp)) {
      throw failure(400, 'Send the one-time code: {otp}.');
    }
    const secrets = await vpnSecrets(await secretOwnerOf(req), true).catch((e) => {
      throw failure(Number(e?.status) === 409 ? 409 : 503, `Your secret store could not be read, so nothing was sent to the VPN: ${ e?.message || e }`);
    });
    const missing = vpnMissing(secrets);

    if (missing.length) {
      throw failure(409, `Connect a VPN first: ${ missing.join(', ') } ${ missing.length === 1 ? 'is' : 'are' } not saved.`);
    }
    // Said now and again at the end, and read on the short floor in between: the pod starting and the
    // tunnel coming up are steps nothing here is told about.
    vpnLoggingIn++;
    vpnChanged();
    try {
      await ensureVpnPod(true);
      // The pod may be new: openvpn and tinyproxy are installed as it starts.
      for (let i = 0; i < loginPollAttempts; i++) {
        if (await vpnControl('GET', '/status', null, 2_000).then(() => true, () => false)) {
          break;
        }
        await sleep(loginPollMs);
      }
      const state = await vpnControl('POST', '/login', {
        username: secrets.username, password: secrets.password, ca: secrets.ca, ta: secrets.ta, otp, waitMs: 45_000, server: { remotes: vpnRemotes(secrets.remote) },
      }, 60_000);

      if (state.phase === 'connected') {
        const doc = await vpnDoc();

        await vpnWriteDoc({
          ...doc, asks: [], dismissedAt: '', lastLogin: { at: new Date(now()).toISOString(), since: state.since },
        });
        onConnected();
      }

      return state;
    } finally {
      vpnLoggingIn--;
      vpnChanged();
    }
  }

  return {
    labAnswers,
    vpnToken,
    ensureVpnPod,
    vpnControl,
    vpnSecrets,
    vpnMissing,
    vpnDoc,
    vpnWriteDoc,
    vpnChanged,
    vpnStatus,
    vpnRequest,
    vpnLogin,
    isLoggingIn: () => vpnLoggingIn > 0,
  };
}
