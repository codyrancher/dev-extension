// Zero-dependency CDP browser driver for standard-mode E2E validation and presentation videos.
//
// Connects to an existing Chromium CDP endpoint (cdpDriverEndpoint says which) in its own isolated
// Target.createBrowserContext so it never disturbs any user tabs or cookies. Supports desktop/mobile
// viewports, screenshots, and screencast-to-MP4 recording via ffmpeg.
import fs from 'node:fs';
import path from 'node:path';
import { lookup } from 'node:dns/promises';
import { spawn } from 'node:child_process';

/** dev-api's CDP relay (dev-api/browser-relay.mjs, BROWSER_RELAY_PREFIX). */
export const CDP_DRIVER_RELAY = '/browser/cdp';
const FFMPEG_BIN = process.env.E2E_FFMPEG
  || (fs.existsSync('/workspaces/.shared/playwright/ffmpeg-1013/ffmpeg-linux')
    ? '/workspaces/.shared/playwright/ffmpeg-1013/ffmpeg-linux'
    : 'ffmpeg');

/**
 * The CDP endpoint to drive: `asked`, else E2E_CDP, else CLAUDE_BROWSER_CDP. The shared browser is not reachable directly:
 * its NetworkPolicy admits dev-api alone, and everything else goes through dev-api's relay, which refuses a workspace
 * pod without its person's proof. So the relay is reached through DEV_PROOF_API when a command dev-shell ran has one:
 * dev-shell's broker adds the proof there, websockets too. With nothing named, that is the default; with no
 * DEV_PROOF_API either, this says how to get one rather than waiting on an address that never answers.
 */
export function cdpDriverEndpoint(asked = '', env = process.env) {
  const proven = env.DEV_PROOF_API ? `${ String(env.DEV_PROOF_API).replace(/\/+$/, '') }${ CDP_DRIVER_RELAY }` : '';
  const named = String(asked || env.E2E_CDP || env.CLAUDE_BROWSER_CDP || '').trim().replace(/\/+$/, '');

  if (!named) {
    if (proven) {
      return proven;
    }
    throw new Error('No browser to drive: run this through dev-shell, whose DEV_PROOF_API reaches dev-api\'s browser relay (' +
      `${ CDP_DRIVER_RELAY }), or set E2E_CDP to a Chromium's CDP address. The shared browser itself admits only dev-api.`);
  }

  // A leased workspace's CLAUDE_BROWSER_CDP names the relay on dev-api, which answers 403 without the proof.
  return proven && new URL(named).pathname === CDP_DRIVER_RELAY ? proven : named;
}

/**
 * The browser's websocket at `base`'s address: Chromium names its own (127.0.0.1:9222), and the relay names its path
 * already (`/browser/cdp/devtools/...`), so its prefix is added only when it is not there.
 */
export function cdpDriverSocketUrl(base, named) {
  const at = new URL(base);
  const prefix = at.pathname.replace(/\/+$/, '');
  const path = new URL(named).pathname;

  return `${ at.origin.replace(/^http/, 'ws') }${ path.startsWith(`${ prefix }/`) ? path : `${ prefix }${ path }` }`;
}

/** The endpoint as a base for `/json/*` and `/devtools/*`: its path kept (the relay's), a Chromium's host by address. */
async function resolveCdpBase(raw) {
  const url = new URL(cdpDriverEndpoint(raw));

  // Chromium refuses a Host that is a name; the relay sets its own.
  if (!['localhost', '127.0.0.1'].includes(url.hostname) && !/^[0-9.]+$/.test(url.hostname) && !url.hostname.includes(':')) {
    url.hostname = (await lookup(url.hostname)).address;
  }

  return `${ url.origin }${ url.pathname.replace(/\/+$/, '') }`;
}

class CdpSocket {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.seq = 0;
    this.pending = new Map();
    this.listeners = new Map();
    this.ws = null;
  }

  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', (e) => reject(new Error(`CDP connect failed (${ this.wsUrl }): ${ e?.message || 'socket error' }`)), { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));

      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);

        this.pending.delete(msg.id);
        if (msg.error) {
          reject(new Error(`CDP ${ msg.error.message } (${ msg.error.code })`));
        } else {
          resolve(msg.result || {});
        }
      } else if (msg.method) {
        const key = msg.sessionId ? `${ msg.sessionId }:${ msg.method }` : msg.method;

        for (const fn of this.listeners.get(key) || []) {
          fn(msg.params || {});
        }
      }
    });
  }

  send(method, params = {}, sessionId = undefined) {
    const id = ++this.seq;
    const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };

    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify(payload));
    });
  }

  on(method, fn, sessionId = undefined) {
    const key = sessionId ? `${ sessionId }:${ method }` : method;

    if (!this.listeners.has(key)) {
      this.listeners.set(key, new Set());
    }
    this.listeners.get(key).add(fn);

    return () => this.listeners.get(key)?.delete(fn);
  }

  close() {
    try {
      this.ws?.close();
    } catch {}
  }
}

export class CdpPage {
  constructor(sock, { browserContextId, targetId, sessionId }) {
    this.sock = sock;
    this.browserContextId = browserContextId;
    this.targetId = targetId;
    this.sessionId = sessionId;
    this.consoleErrors = [];
    this.pageErrors = [];
    this.recording = null;
    this.cursor = { x: 64, y: 64 };
  }

  send(method, params = {}) {
    return this.sock.send(method, params, this.sessionId);
  }

  on(method, fn) {
    return this.sock.on(method, fn, this.sessionId);
  }

  async init({ width = 1440, height = 900, isMobile = false } = {}) {
    await this.send('Page.enable');
    await this.send('Runtime.enable');
    await this.send('Network.enable');
    await this.send('Security.setIgnoreCertificateErrors', { ignore: true }).catch(() => {});
    // This tab is automation: a Dev page loaded here makes none of the writes a person's visit makes
    // (visit-gate.mjs), whatever it clicks. A spec that needs a visit deletes window.__devAutomation.
    // Automated tabs also default to hooks-off (S-8) unless a spec explicitly sets dev.hooks or passes ?dev-hooks=on.
    await this.send('Page.addScriptToEvaluateOnNewDocument', {
      source: "window.__devAutomation = true; try { if (!window.sessionStorage.getItem('dev.hooks')) window.sessionStorage.setItem('dev.hooks', 'off'); } catch {}",
    }).catch(() => {});
    await this.setViewport(width, height, { isMobile });

    this.on('Runtime.exceptionThrown', (p) => {
      const desc = p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || 'Uncaught exception';

      this.pageErrors.push(desc);
    });
    this.on('Runtime.consoleAPICalled', (p) => {
      if (p.type === 'error') {
        const text = (p.args || []).map((a) => a.value ?? a.description ?? '').join(' ');

        this.consoleErrors.push(text);
      }
    });
  }

  async setViewport(width, height, { isMobile = false, deviceScaleFactor = isMobile ? 2 : 1 } = {}) {
    await this.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor,
      mobile: isMobile,
    });
    if (isMobile) {
      await this.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    } else {
      await this.send('Emulation.setTouchEmulationEnabled', { enabled: false });
    }
  }

  async setCookie({ name, value, url, path: cookiePath = '/', secure = true, httpOnly = false }) {
    await this.send('Network.setCookie', {
      name, value, url, path: cookiePath, secure, httpOnly,
    });
  }

  async goto(url, { waitMs = 1500 } = {}) {
    await this.send('Page.navigate', { url });
    await this.waitForLoad();
    if (waitMs) {
      await sleep(waitMs);
    }
  }

  async waitForLoad(timeoutMs = 30_000) {
    const start = Date.now();

    while (Date.now() - start < timeoutMs) {
      const state = await this.eval('document.readyState').catch(() => '');

      if (state === 'complete' || state === 'interactive') {
        return;
      }
      await sleep(150);
    }
    throw new Error(`Timed out waiting for page load after ${ timeoutMs }ms`);
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression:    `(async () => (${ expression }))()`,
      awaitPromise:  true,
      returnByValue: true,
    });

    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'eval failed');
    }

    return res.result?.value;
  }

  async waitFor(selector, { timeoutMs = 20_000, visible = true } = {}) {
    const start = Date.now();
    const sel = JSON.stringify(selector);

    while (Date.now() - start < timeoutMs) {
      const ok = await this.eval(`(() => {
        const el = document.querySelector(${ sel });
        if (!el) return false;
        if (!${ visible }) return true;
        const r = el.getBoundingClientRect();
        const s = getComputedStyle(el);
        return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
      })()`).catch(() => false);

      if (ok) {
        return true;
      }
      await sleep(200);
    }
    throw new Error(`Timed out waiting for selector: ${ selector }`);
  }

  async waitForText(text, { timeoutMs = 20_000 } = {}) {
    const start = Date.now();
    const needle = JSON.stringify(text);

    while (Date.now() - start < timeoutMs) {
      const ok = await this.eval(`document.body && document.body.innerText.includes(${ needle })`).catch(() => false);

      if (ok) {
        return true;
      }
      await sleep(200);
    }
    throw new Error(`Timed out waiting for text: ${ text }`);
  }

  async click(selector, { smooth = false } = {}) {
    await this.waitFor(selector);
    const box = await this.eval(`(() => {
      const el = document.querySelector(${ JSON.stringify(selector) });
      el.scrollIntoView({ block: 'center', inline: 'center' });
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);

    if (smooth) {
      await this.moveCursor(box.x, box.y);
    }
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 });
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 });
    this.cursor = box;
  }

  async clickText(text, { tag = 'button, a, [role="tab"], [role="button"]', smooth = false } = {}) {
    const box = await this.eval(`(() => {
      const target = ${ JSON.stringify(text) }.trim().toLowerCase();
      for (const el of document.querySelectorAll(${ JSON.stringify(tag) })) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        if ((el.innerText || el.textContent || '').trim().toLowerCase() === target) {
          el.scrollIntoView({ block: 'center', inline: 'center' });
          const r2 = el.getBoundingClientRect();
          return { x: r2.left + r2.width / 2, y: r2.top + r2.height / 2 };
        }
      }
      return null;
    })()`);

    if (!box) {
      throw new Error(`Could not find clickable element with text "${ text }"`);
    }
    if (smooth) {
      await this.moveCursor(box.x, box.y);
    }
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 });
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 });
    this.cursor = box;
  }

  async type(selector, text, { clear = true } = {}) {
    await this.click(selector);
    if (clear) {
      await this.eval(`(() => {
        const el = document.querySelector(${ JSON.stringify(selector) });
        if ('value' in el) {
          el.value = '';
          el.dispatchEvent(new Event('input', { bubbles: true }));
        } else if (el.isContentEditable) {
          el.textContent = '';
        }
      })()`);
    }
    await this.send('Input.insertText', { text });
  }

  async moveCursor(toX, toY, steps = 16) {
    const fromX = this.cursor.x;
    const fromY = this.cursor.y;

    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const ease = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      const x = fromX + (toX - fromX) * ease;
      const y = fromY + (toY - fromY) * ease;

      await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
      await this.eval(`window.__e2eCursor && window.__e2eCursor(${ x }, ${ y })`).catch(() => {});
      await sleep(14);
    }
    this.cursor = { x: toX, y: toY };
  }

  async installPresentationOverlay() {
    await this.eval(`(() => {
      if (document.getElementById('__e2e-cursor')) return;
      const dot = document.createElement('div');
      dot.id = '__e2e-cursor';
      Object.assign(dot.style, {
        position: 'fixed', left: '0px', top: '0px', width: '16px', height: '16px',
        marginLeft: '-8px', marginTop: '-8px', borderRadius: '50%',
        background: 'rgba(61, 152, 211, 0.85)', border: '2px solid #fff',
        boxShadow: '0 2px 8px rgba(0,0,0,0.35)', pointerEvents: 'none', zIndex: '2147483647',
        transition: 'transform 60ms linear',
      });
      document.body.appendChild(dot);
      window.__e2eCursor = (x, y) => { dot.style.transform = 'translate(' + x + 'px,' + y + 'px)'; };

      const banner = document.createElement('div');
      banner.id = '__e2e-caption';
      Object.assign(banner.style, {
        position: 'fixed', left: '50%', bottom: '18px', transform: 'translateX(-50%)',
        padding: '8px 16px', borderRadius: '999px', background: 'rgba(15, 23, 42, 0.86)',
        color: '#f8fafc', font: '500 13px/1.3 system-ui, sans-serif', letterSpacing: '0.01em',
        boxShadow: '0 4px 16px rgba(0,0,0,0.35)', pointerEvents: 'none', zIndex: '2147483647',
        display: 'none',
      });
      document.body.appendChild(banner);
      window.__e2eCaption = (msg) => {
        banner.textContent = msg || '';
        banner.style.display = msg ? 'block' : 'none';
      };
    })()`).catch(() => {});
  }

  async caption(text) {
    await this.installPresentationOverlay();
    await this.eval(`window.__e2eCaption && window.__e2eCaption(${ JSON.stringify(text || '') })`).catch(() => {});
  }

  async screenshot(outPath) {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });

    fs.writeFileSync(outPath, Buffer.from(data, 'base64'));

    return outPath;
  }

  async startRecording(outPath, { fps = 12 } = {}) {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    let errOut = '';
    const proc = spawn(FFMPEG_BIN, [
      '-y',
      '-f', 'image2pipe',
      '-vcodec', 'mjpeg',
      '-framerate', String(fps),
      '-i', 'pipe:0',
      '-vf', 'scale=1440:900:force_original_aspect_ratio=decrease,pad=1440:900:(ow-iw)/2:(oh-ih)/2:color=0x0f172a',
      '-c:v', 'libvpx-vp9',
      '-b:v', '0',
      '-crf', '32',
      '-deadline', 'realtime',
      '-cpu-used', '6',
      outPath,
    ], { stdio: ['pipe', 'ignore', 'pipe'] });

    proc.stderr.on('data', (d) => { errOut = (errOut + d.toString()).slice(-600); });
    const done = new Promise((resolve, reject) => {
      proc.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${ code }: ${ errOut.trim() }`))));
      proc.on('error', reject);
    });

    let frameIdx = 0;
    const unsub = this.on('Page.screencastFrame', async(frame) => {
      try {
        await this.send('Page.screencastFrameAck', { sessionId: frame.sessionId });
        if (!proc.stdin.destroyed && proc.stdin.writable) {
          proc.stdin.write(Buffer.from(frame.data, 'base64'));
          frameIdx++;
        }
      } catch {}
    });

    await this.installPresentationOverlay();
    await this.send('Page.startScreencast', { format: 'jpeg', quality: 88, everyNthFrame: 1 });
    this.recording = { outPath, proc, done, unsub, getCount: () => frameIdx };
  }

  async stopRecording() {
    if (!this.recording) {
      return null;
    }
    const { outPath, proc, done, unsub, getCount } = this.recording;

    this.recording = null;
    await this.send('Page.stopScreencast').catch(() => {});
    unsub();
    try { proc.stdin.end(); } catch {}

    if (getCount() === 0) {
      try { proc.kill(); } catch {}
      await done.catch(() => {});
      fs.rmSync(outPath, { force: true });

      return null;
    }

    await done;

    return outPath;
  }

  async close() {
    await this.stopRecording().catch(() => {});
    await this.sock.send('Target.disposeBrowserContext', { browserContextId: this.browserContextId }).catch(() => {});
  }
}

export async function openCdpBrowser({ cdpUrl = '', width = 1440, height = 900, isMobile = false } = {}) {
  const base = await resolveCdpBase(cdpUrl);
  const answer = await fetch(`${ base }/json/version`);

  if (!answer.ok) {
    throw new Error(`${ base }/json/version answered ${ answer.status }: ${ (await answer.text()).slice(0, 200) }`);
  }
  const version = await answer.json();
  const wsUrl = cdpDriverSocketUrl(base, version.webSocketDebuggerUrl);
  const sock = new CdpSocket(wsUrl);

  await sock.connect();
  const { browserContextId } = await sock.send('Target.createBrowserContext', { disposeOnDetach: true });
  const { targetId } = await sock.send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await sock.send('Target.attachToTarget', { targetId, flatten: true });
  const page = new CdpPage(sock, { browserContextId, targetId, sessionId });

  await page.init({ width, height, isMobile });

  return {
    page,
    close: async() => {
      await page.close();
      sock.close();
    },
  };
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
