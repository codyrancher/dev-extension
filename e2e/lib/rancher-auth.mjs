// Authenticate a CDP page against a Rancher instance, either by injecting a bearer token cookie
// (fast path when RANCHER_TOKEN is available) or via the Rancher login API + cookie.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sleep } from './cdp-driver.mjs';

/** `RANCHER_URL` and `RANCHER_TOKEN` as Workbench's panel left them in `~/.rancher/env`; empty when nobody opened it. */
export function loadRancherEnv() {
  const out = {};
  const file = path.join(os.homedir(), '.rancher', 'env');

  if (!fs.existsSync(file)) {
    return out;
  }
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = /^\s*(?:export\s+)?([A-Z0-9_]+)=(.*)$/.exec(line);

    if (m) {
      out[m[1]] = m[2].replace(/^['"]|['"]$/g, '').trim();
    }
  }

  return out;
}

/**
 * Sign into Rancher via `/v3-public/localProviders/local?action=login` when given username + password,
 * or reuse an existing bearer token, then set the `R_SESS` cookie on the page's browser context.
 */
export async function authenticateRancher(page, {
  baseUrl, token = '', username = 'admin', password = '',
}) {
  const origin = new URL(baseUrl).origin;
  let sess = token.trim();

  if (!sess) {
    if (!password) {
      throw new Error('authenticateRancher requires either a token or a password');
    }
    const prevTls = process.env.NODE_TLS_REJECT_UNAUTHORIZED;

    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
    try {
      const res = await fetch(`${ origin }/v3-public/localProviders/local?action=login`, {
        method:  'POST',
        headers: { 'content-type': 'application/json' },
        body:    JSON.stringify({
          username,
          password,
          responseType: 'cookie',
          ttl:          57600000,
        }),
      });

      if (!res.ok) {
        const text = await res.text().catch(() => '');

        throw new Error(`Rancher login failed (${ res.status }): ${ text.slice(0, 200) }`);
      }
      const setCookie = res.headers.get('set-cookie') || '';
      const match = /R_SESS=([^;]+)/.exec(setCookie);

      if (match) {
        sess = match[1];
      } else {
        const json = await res.json().catch(() => ({}));

        sess = json.token || '';
      }
    } finally {
      if (prevTls === undefined) {
        delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
      } else {
        process.env.NODE_TLS_REJECT_UNAUTHORIZED = prevTls;
      }
    }
  }

  if (!sess) {
    throw new Error('Could not obtain R_SESS token from Rancher');
  }

  await page.setCookie({
    name:     'R_SESS',
    value:    sess,
    url:      origin,
    path:     '/',
    secure:   origin.startsWith('https://'),
    httpOnly: false,
  });

  // Warm the origin so Vuex & extension loader initialize cleanly.
  await page.goto(`${ origin }/dashboard/dev/c/_/my-work`, { waitMs: 2500 });
  await sleep(500);

  return sess;
}

/** Build a Dev extension URL on the target Rancher, optionally selecting the live channel. */
export function devUrl(baseUrl, subPath, { channel = '' } = {}) {
  const origin = new URL(baseUrl).origin;
  const clean = subPath.replace(/^\/+/, '');
  const sep = clean.includes('?') ? '&' : '?';

  return `${ origin }/dashboard/dev/c/_/${ clean }${ channel ? `${ sep }dev-channel=${ encodeURIComponent(channel) }` : '' }`;
}
