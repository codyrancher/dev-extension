// CDP session transport, GitHub user-attachments upload/fetch, and review attachment sanitizer.
// Extracted from dev-api/server.mjs so it can be unit-tested and bundled cleanly via server-bundle.mjs.

import cryptoBrowserUpload from 'node:crypto';
import fsBrowserUpload from 'node:fs';
import osBrowserUpload from 'node:os';
import pathBrowserUpload from 'node:path';
import { GITHUB_UPLOAD_PROBE, GITHUB_UPLOAD_REACT, githubUploadGuard } from './github-upload.mjs';

/** One CDP session on one target: send a command, wait for its id to come back. */
export function cdpSession(wsUrl) {
  const socket = new WebSocket(wsUrl);
  const pending = new Map();
  let seq = 0;

  const ready = new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', () => reject(new Error('The shared GitHub browser refused a CDP connection.')), { once: true });
  });

  const listeners = new Map();

  socket.addEventListener('message', (event) => {
    let msg;

    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }
    const waiter = msg.id && pending.get(msg.id);

    if (waiter) {
      pending.delete(msg.id);
      msg.error ? waiter.reject(new Error(msg.error.message || 'CDP error')) : waiter.resolve(msg.result);

      return;
    }
    // An event rather than a reply: whoever asked for this method hears it.
    for (const fn of listeners.get(msg.method) || []) {
      try {
        fn(msg.params || {});
      } catch { /* a listener's own fault, not the socket's */ }
    }
  });

  return {
    /** Hear a CDP event - `Network.responseReceived` and friends. */
    on(method, fn) {
      listeners.set(method, [...(listeners.get(method) || []), fn]);
    },
    async send(method, params = {}) {
      await ready;
      const id = ++seq;

      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        socket.send(JSON.stringify({ id, method, params }));
        setTimeout(() => {
          if (pending.delete(id)) {
            reject(new Error(`${ method } timed out against the shared GitHub browser.`));
          }
        }, 120_000);
      });
    },
    close() {
      try {
        socket.close();
      } catch { /* already gone */ }
    },
  };
}

/** Evaluate an async function in the page and return its value, surfacing a thrown Error. */
export async function evaluate(session, fn, arg) {
  const result = await session.send('Runtime.evaluate', {
    expression:    `(${ fn.toString() })(${ JSON.stringify(arg) })`,
    awaitPromise:  true,
    returnByValue: true,
  });

  if (result.exceptionDetails) {
    const thrown = result.exceptionDetails.exception;

    throw new Error(thrown?.description || thrown?.value || result.exceptionDetails.text || 'The page threw.');
  }

  return result.result?.value;
}

/**
 * The page-side half. Runs in the shared browser on a PR page, where the classic comment box has
 * rendered the one CSRF token `/upload/policies/assets` accepts - the generic per-form
 * `authenticity_token` is rejected with an HTML error page, which is why this asks for
 * `input.js-data-upload-policy-url-csrf` by name.
 */
const BROWSER_UPLOAD_IN_PAGE = async({ b64, name, ct }) => {
  const token = document.querySelector('input.js-data-upload-policy-url-csrf')?.value;

  if (!token) {
    throw new Error('no js-data-upload-policy-url-csrf token on the page - is the shared browser signed in to GitHub?');
  }

  const repoId = document.querySelector('file-attachment[data-upload-repository-id]')?.getAttribute('data-upload-repository-id')
    || document.querySelector('meta[name="octolytics-dimension-repository_id"]')?.content;
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const polForm = new FormData();

  polForm.append('name', name);
  polForm.append('size', String(bytes.length));
  polForm.append('content_type', ct);
  polForm.append('repository_id', String(repoId));
  polForm.append('authenticity_token', token);

  const polResp = await fetch('/upload/policies/assets', { method: 'POST', headers: { Accept: 'application/json' }, body: polForm });

  if (!polResp.ok) {
    throw new Error(`policy ${ polResp.status }: ${ (await polResp.text()).slice(0, 300) }`);
  }
  const pol = await polResp.json();
  const form = new FormData();

  for (const [k, v] of Object.entries(pol.form)) {
    form.append(k, String(v));
  }
  form.append('file', new Blob([bytes], { type: ct }), name);

  const upResp = await fetch(pol.upload_url, { method: 'POST', body: form, mode: 'cors' });

  if (!upResp.ok) {
    throw new Error(`upload ${ upResp.status }: ${ (await upResp.text()).slice(0, 200) }`);
  }

  // Without the confirm the asset stays unconfirmed and its href 404s later, once the comment
  // carrying it is already public.
  if (pol.asset_upload_url) {
    const body = new FormData();

    body.append('authenticity_token', pol.asset_upload_authenticity_token);

    const confirm = await fetch(pol.asset_upload_url, { method: 'PUT', headers: { Accept: 'application/json' }, body });

    if (!confirm.ok) {
      throw new Error(`confirm ${ confirm.status }`);
    }
  }

  return pol.asset.href;
};

const BROWSER_UPLOAD_ASSET_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
/** How long a fetched attachment is kept for the next read of it, and how much of the disk and how many: a before and an after can be 100 MB each. */
const BROWSER_UPLOAD_ASSET_KEEP_MS = 10 * 60_000;
const BROWSER_UPLOAD_ASSET_KEEP_BYTES = 256 * 1024 * 1024;
const BROWSER_UPLOAD_ASSET_KEEP_MOST = 200;

export function cleanAttachments(list) {
  if (!Array.isArray(list)) {
    return [];
  }

  return list
    .filter((a) => a && typeof a.path === 'string' && a.path.trim())
    .map((a) => ({ path: a.path.trim().slice(0, 400), caption: typeof a.caption === 'string' ? a.caption.slice(0, 400) : '' }));
}

/** GitHub `user-attachments` upload and fetch helpers, over the browser of whoever each is for (`cdpBase(person)`). */
export function browserUploadFor({
  cdpBase,
  githubSigninAsk,
  githubSigninWho,
  uploadTypes,
  extOf,
  failure,
  fetch: fetchFn = globalThis.fetch,
  fs: fsApi = fsBrowserUpload,
  path: pathApi = pathBrowserUpload,
  read = (file) => fsApi.readFileSync(file),
  connect = cdpSession,
  evalInPage = evaluate,
  timeoutMs = 60_000,
  pollMs = 1000,
  keepBytes = BROWSER_UPLOAD_ASSET_KEEP_BYTES,
  keepMs = BROWSER_UPLOAD_ASSET_KEEP_MS,
}) {
  /** person and address -> { flight, value }: `value` once it is fetched, and `flight` its promise from the start. */
  const assets = new Map();
  const uploadCache = new Map();

  function dropAsset(at, held) {
    if (assets.get(at) === held) {
      assets.delete(at);
      held.value?.close?.();
    }
  }

  /**
   * An attachment's bytes, in a file and never whole in memory: a recording may be 100 MB, and is read a range at a
   * time. The file has no name from the start, so its space is free again when it is closed or this process ends.
   */
  async function holdAsset(type, chunks) {
    const at = pathApi.join(osBrowserUpload.tmpdir(), `dev-api-asset-${ cryptoBrowserUpload.randomUUID() }`);
    const file = await fsBrowserUpload.promises.open(at, 'wx+', 0o600);
    let size = 0;
    let open = true;
    const close = () => {
      open = false;
      file.close().catch(() => {});
    };

    try {
      await fsBrowserUpload.promises.unlink(at);
      for await (const chunk of chunks) {
        size += chunk.length;
        if (size > keepBytes) {
          throw failure(413, 'the attachment is too large to hold');
        }
        await file.writeFile(chunk);
      }
    } catch (e) {
      close();
      throw e;
    }

    return {
      type,
      size,
      close,
      /** A descriptor of its own, the caller's to close, so a player's range is read to its end though this is dropped. */
      open: () => {
        if (!open) {
          throw failure(503, 'the attachment is being fetched again: ask once more');
        }

        return fsBrowserUpload.openSync(`/proc/self/fd/${ file.fd }`, 'r');
      },
    };
  }

  /**
   * One attachment, `{ type, size, open }`, or `{ type, size, tooBig: true }` for one that is not shown here. Asked for by
   * every range a player reads, several at once, so it is fetched once and held: for ten minutes, and until newer ones
   * need its room. The newest stays whatever its size. Held for `person` alone: a private one is what their session sees.
   */
  function fetchGithubAsset(assetUrl, person = null) {
    const at = `${ person?.owner || '' } ${ assetUrl }`;

    if (!assets.has(at)) {
      const held = { value: null };

      assets.set(at, held);
      held.flight = readGithubAsset(assetUrl, person).then((value) => {
        held.value = value;
        setTimeout(dropAsset, keepMs, at, held).unref();
        let room = keepBytes - [...assets.values()].reduce((sum, a) => sum + (a.value?.open ? a.value.size : 0), 0);

        for (const [key, a] of assets) {
          if (a.value && a !== held && (room < 0 || assets.size > BROWSER_UPLOAD_ASSET_KEEP_MOST)) {
            room += a.value.open ? a.value.size : 0;
            dropAsset(key, a);
          }
        }

        return value;
      }, (e) => {
        dropAsset(at, held);
        throw e;
      });
    }

    return assets.get(at).flight;
  }

  /**
   * One attachment OUT of `user-attachments`.
   *
   * On a public repository the asset is a redirect to a signed S3 URL that anyone may follow, so
   * this pod fetches it itself - as a browser, since GitHub answers 404 to a bare client. What
   * that cannot reach (a private repository, an asset only a session may see) falls back to the
   * browser `person`'s agents are signed in with, the same one the upload uses; there the bytes come back over CDP,
   * so only small ones (8 MB) - a big recording is meant to be opened on GitHub.
   */
  async function readGithubAsset(assetUrl, person) {
    try {
      const direct = await fetchFn(assetUrl, {
        redirect: 'follow',
        headers:  { 'user-agent': BROWSER_UPLOAD_ASSET_UA, accept: 'image/avif,image/webp,image/*,video/*,*/*' },
      });
      const type = direct.headers.get('content-type') || '';

      // A 404 comes back as GitHub's own HTML page, which is not the attachment.
      if (direct.ok && !/text\/html/.test(type)) {
        return await holdAsset(type || 'application/octet-stream', direct.body);
      }
      await direct.body?.cancel?.();
    } catch { /* the browser below is the other way */ }

    const base = await cdpBase(person);
    const opened = await fetchFn(`${ base }/json/new?${ encodeURIComponent('https://github.com/') }`, { method: 'PUT' })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`the shared GitHub browser would not open a tab (${ r.status })`))));
    const session = connect(opened.webSocketDebuggerUrl);

    try {
      // The page cannot fetch it: the asset redirects to a signed URL on another origin that
      // sends no CORS headers, so a page-side `fetch` fails whatever its credentials. The
      // browser's own network has no such rule - so the tab is navigated to the asset and the
      // response body is read out of the network log, redirects and cookies included.
      await session.send('Network.enable');
      await session.send('Page.enable');

      let main = '';
      let status = 0;
      let type = '';
      let landed = '';
      const finished = new Promise((resolve) => {
        session.on('Network.responseReceived', (p) => {
          if (p.type === 'Document' || p.requestId === main) {
            main = p.requestId;
            status = p.response?.status || 0;
            type = p.response?.mimeType || '';
            landed = p.response?.url || '';
            // A recording never finishes loading here: Chrome plays it in a media document, which drops this
            // request and asks for the file again in ranges, so neither event below comes for it, and every
            // recording GitHub serves only to a signed-in browser (a drafted reply's, not posted yet) waited out
            // the minute and failed. Where it landed is a signed address, read below without the browser.
            if (status < 400 && /^(video|audio)\//.test(type)) {
              resolve(-3);
            }
          }
        });
        session.on('Network.loadingFinished', (p) => {
          if (p.requestId === main) {
            resolve(p.encodedDataLength || 0);
          }
        });
        session.on('Network.loadingFailed', (p) => {
          if (p.requestId === main) {
            resolve(-1);
          }
        });
        setTimeout(() => resolve(-2), timeoutMs);
      });

      await session.send('Page.navigate', { url: assetUrl });
      const size = await finished;

      if (size === -2) {
        throw failure(504, 'the shared browser did not finish loading the attachment');
      }
      if (size === -1 || (status && status >= 400)) {
        throw failure(502, `GitHub asset -> ${ status || 'load failed' }`);
      }
      if (size === -3) {
        const signed = await fetchFn(landed, { headers: { 'user-agent': BROWSER_UPLOAD_ASSET_UA } });
        const length = Number(signed.headers.get('content-length')) || 0;

        if (!signed.ok) {
          await signed.body?.cancel?.();
          throw failure(502, `GitHub asset -> ${ signed.status }`);
        }
        if (length > 8 * 1024 * 1024) {
          await signed.body?.cancel?.();

          return { type, size: length, tooBig: true };
        }

        return await holdAsset(type, signed.body);
      }
      if (size > 8 * 1024 * 1024) {
        return { type, size, tooBig: true };
      }
      const got = await session.send('Network.getResponseBody', { requestId: main });

      return await holdAsset(type, [Buffer.from(got.body || '', got.base64Encoded ? 'base64' : 'utf8')]);
    } finally {
      session.close();
      await fetchFn(`${ base }/json/close/${ opened.id }`).catch(() => {});
    }
  }

  /**
   * One file to `user-attachments`, through `person`'s own browser, as the `user-attachments` href.
   *
   * `hostUrl` is the PR's own page. A page with the classic uploader gets BROWSER_UPLOAD_IN_PAGE; the React
   * pull request page, which has none, gets its bottom comment box (github-upload.mjs). The tab is
   * opened blank and told to refuse every write to GitHub but the upload's own before it loads the
   * page, so nothing it does while uploading can post a comment, a review or a draft. The viewport is
   * forced because the shared browser's display can be 1x1 when nobody is watching it, and GitHub then
   * serves a mobile layout with no uploader at all.
   */
  async function uploadToGithub(file, hostUrl, person = null) {
    const stat = fsApi.statSync(file);
    const key = `${ file }:${ stat.size }:${ stat.mtimeMs }`;

    if (uploadCache.has(key)) {
      return { href: uploadCache.get(key), cached: true };
    }

    const name = pathApi.basename(file);
    const ct = uploadTypes[extOf(file)];

    if (!ct) {
      throw new Error(`${ name } is not an image or a recording, so it cannot be uploaded.`);
    }

    const base = await cdpBase(person);
    const opened = await fetchFn(`${ base }/json/new?about:blank`, { method: 'PUT' })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`the shared GitHub browser would not open a tab (${ r.status })`))));
    const session = connect(opened.webSocketDebuggerUrl);

    try {
      await githubUploadGuard(session);
      await session.send('Page.enable');
      await session.send('Runtime.enable');
      await session.send('Emulation.setDeviceMetricsOverride', {
        width: 1280, height: 800, deviceScaleFactor: 1, mobile: false,
      });
      await session.send('Page.navigate', { url: hostUrl });
      // The wait for an uploader, which is also the wait for the login to be there. A loaded page with
      // neither uploader is given three more looks, not the minute this used to wait for nothing.
      const deadline = Date.now() + Math.min(timeoutMs, 30_000);
      let page;

      for (let missing = 0; ;) {
        page = await evalInPage(session, GITHUB_UPLOAD_PROBE);

        if (page.mode) {
          break;
        }
        /*
         * Signed out says so as soon as the page is in, rather than at the deadline.
         *
         * GitHub names the person it is serving in `meta[name="user-login"]`, empty for nobody. A pull
         * request is public, so signed out it renders the visitor's page - marketing header, no comment
         * box, no sign-in form - and the check below for a form missed it: on 2026-11-18 a review would
         * not submit because the shared browser had lost its session, and this said it was signed in.
         */
        if (page.loaded && page.signedOut) {
          await githubSigninAsk(githubSigninWho(file), `uploading ${ name }`, person).catch(() => {});
          throw new Error(`The shared GitHub browser is signed out of GitHub, so ${ name } could not be uploaded and nothing was submitted. Open it from the Tools page (Open the GitHub browser), sign in, and submit again.`);
        }
        if ((page.loaded && !page.box && ++missing > 3) || Date.now() > deadline) {
          const seen = await evalInPage(session, () => ({
            title:    document.title,
            url:      location.href,
            login:    !!document.querySelector('form[action^="/session"], input[name="login"]'),
            notFound: /404|not found/i.test(document.title),
          })).catch(() => null);
          const where = seen ? `it ended on ${ seen.url } ("${ seen.title }")` : 'and the page could not be read';

          if (seen?.login) {
            await githubSigninAsk(githubSigninWho(file), `uploading ${ name }`, person).catch(() => {});
          }
          const why = !seen ? ''
            : seen.login ? ' That is a sign-in page: the shared browser is signed out of GitHub, so open it from the Tools page (Open the GitHub browser) and sign in.'
              : seen.notFound ? ' That is a 404: the pull request is not where this looked for it, which usually means the workspace is pointed at the wrong repository.'
                : ` The browser is signed in, and this page has no uploader${ page.box ? ': its comment box never became usable' : '' }.`;

          throw new Error(`GitHub's uploader is not on ${ hostUrl } - ${ where }.${ why }`);
        }
        await new Promise((r) => setTimeout(r, pollMs));
      }

      const href = await evalInPage(session, page.mode === 'classic' ? BROWSER_UPLOAD_IN_PAGE : GITHUB_UPLOAD_REACT, { b64: read(file).toString('base64'), name, ct });

      if (!href) {
        throw new Error(`GitHub accepted ${ name } but returned no href.`);
      }
      uploadCache.set(key, href);

      return { href, cached: false };
    } finally {
      session.close();
      await fetchFn(`${ base }/json/close/${ opened.id }`).catch(() => null);
    }
  }

  return { fetchGithubAsset, uploadToGithub };
}
