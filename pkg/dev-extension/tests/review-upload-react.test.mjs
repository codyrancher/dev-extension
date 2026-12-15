// Review evidence uploaded through GitHub's React pull request page (spec v1, 2026-12-09): the page has no
// classic uploader, so uploadToGithub pastes the file into the bottom comment box and reads the URL back.
//
// What is tested, and against what:
//   - github-upload.mjs's two in-page functions against a fake page: which box (the bottom one, once React
//     has it), the URL read (only one the box did not hold), the box put back, a failure said at once;
//   - the filter on the tab's requests: every write to GitHub held back but the upload's own;
//   - server.mjs's uploadToGithub run over a fake browser session: the filter is on before the page loads,
//     each uploader is used where it is, a page with neither stops in seconds, and the tab is closed;
//   - review-submit.mjs's progress: which upload of how many, in the pending record, and gone once posted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  GITHUB_UPLOAD_PROBE, GITHUB_UPLOAD_REACT, githubUploadHeld, githubUploadGuard,
} from '../dev-api/github-upload.mjs';
import { reviewDocsFor } from '../dev-api/review-docs.mjs';
import { reviewSubmitFor } from '../dev-api/review-submit.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const server = fs.readFileSync(path.join(here, '..', 'dev-api', 'server.mjs'), 'utf8');
const REPO = 'rancher/dashboard';
const ASSET = (id) => `https://github.com/user-attachments/assets/${ id }`;

/** A Markdown box as the page has it: React's own once `react`, with its value and what was sent to it. */
class FakeBox {
  constructor(placeholder, { react = true, value = '' } = {}) {
    this.placeholder = placeholder;
    this.text = value;
    this.events = [];
    this.onPaste = null;
    if (react) {
      this['__reactProps$x1'] = {};
    }
  }

  get value() {
    return this.text;
  }

  set value(v) {
    this.text = v;
  }

  focus() {}

  dispatchEvent(e) {
    this.events.push(e);
    if (e.type === 'paste' && this.onPaste) {
      this.onPaste(e.clipboardData.files[0]);
    }

    return true;
  }
}

/** A page with `boxes` (every Markdown box, in document order) and, when `classic`, the old uploader's token. */
function page({ boxes = [], classic = false, login = 'someone', ready = 'complete' } = {}) {
  const saved = {};
  const globals = {
    HTMLTextAreaElement: FakeBox,
    DataTransfer:        class {
      constructor() {
        this.files = [];
        this.items = { add: (f) => this.files.push(f) };
      }
    },
    ClipboardEvent: class extends Event {
      constructor(type, init) {
        super(type, init);
        this.clipboardData = init.clipboardData;
      }
    },
    location: { hostname: 'github.com' },
    document: {
      readyState:       ready,
      querySelectorAll: (sel) => (sel === 'textarea[aria-label="Markdown value"][placeholder="Leave a comment"]' ? boxes.filter((b) => b.placeholder === 'Leave a comment') : []),
      querySelector:    (sel) => (sel === 'input.js-data-upload-policy-url-csrf' ? (classic ? { value: 't' } : null) : sel === 'meta[name="user-login"]' ? { content: login } : null),
    },
  };

  for (const [k, v] of Object.entries(globals)) {
    saved[k] = Object.getOwnPropertyDescriptor(globalThis, k);
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  }

  return () => {
    for (const [k, d] of Object.entries(saved)) {
      if (d) {
        Object.defineProperty(globalThis, k, d);
      } else {
        delete globalThis[k];
      }
    }
  };
}

const b64 = Buffer.from('a png').toString('base64');

// ── Which uploader the page has ──────────────────────────────────────────────────────────────────

test('the probe: the classic token first, the bottom box only once React has it, nothing on a loaded page without either', () => {
  const cases = [
    [{ classic: true, boxes: [new FakeBox('Leave a comment', { react: false })] }, { mode: 'classic', box: true }],
    // The server's own HTML has the box seconds before React replaces it: a paste into that one is lost.
    [{ boxes: [new FakeBox('Leave a comment', { react: false })] }, { mode: '', box: true }],
    [{ boxes: [new FakeBox('Leave a comment', { react: false }), new FakeBox('Leave a comment')] }, { mode: 'react', box: true }],
    // The description's edit form is a Markdown box too; only the bottom one counts.
    [{ boxes: [new FakeBox('Leave a comment'), new FakeBox('Leave a comment', { react: false })] }, { mode: '', box: true }],
    [{ boxes: [new FakeBox('Add a description')] }, { mode: '', box: false }],
  ];

  for (const [shape, want] of cases) {
    const restore = page(shape);

    try {
      const got = GITHUB_UPLOAD_PROBE();

      assert.deepEqual({ mode: got.mode, box: got.box }, want, JSON.stringify(shape.boxes.map((b) => [b.placeholder, !!b['__reactProps$x1']])));
      assert.equal(got.loaded, true);
      assert.equal(got.signedOut, false);
    } finally {
      restore();
    }
  }
  const restore = page({ login: '', ready: 'interactive' });

  try {
    assert.deepEqual(GITHUB_UPLOAD_PROBE(), {
      mode: '', box: false, loaded: false, signedOut: true,
    });
  } finally {
    restore();
  }
});

// ── The upload through the box ─────────────────────────────────────────────────────────────────

test('the React upload: the file is pasted into the bottom box, its new URL is the answer, and the box is left empty', async() => {
  const description = new FakeBox('Leave a comment', { value: `![old](${ ASSET('old-1') })` });
  const bottom = new FakeBox('Leave a comment');
  const restore = page({ boxes: [description, bottom] });
  let pasted = null;

  bottom.onPaste = (file) => {
    pasted = file;
    setTimeout(() => {
      bottom.value = '![Uploading pic.png…]()';
    }, 50);
    setTimeout(() => {
      bottom.value = `![pic.png](${ ASSET('new-2') })`;
    }, 600);
  };
  try {
    assert.equal(await GITHUB_UPLOAD_REACT({ b64, name: 'pic.png', ct: 'image/png' }), ASSET('new-2'));
    assert.equal(pasted.name, 'pic.png');
    assert.equal(pasted.type, 'image/png');
    assert.equal(Buffer.from(await pasted.arrayBuffer()).toString(), 'a png', 'the bytes, built in the page');
    assert.equal(bottom.value, '', 'nothing left in the box');
    assert.equal(bottom.events.at(-1).type, 'input', 'and React told, as a person\'s edit tells it');
    assert.equal(bottom.events.at(-1).bubbles, true);
    assert.equal(description.value, `![old](${ ASSET('old-1') })`, 'the description\'s box untouched');
    assert.deepEqual(description.events, [], 'and never sent anything');
  } finally {
    restore();
  }
});

test('the React upload: a URL already in the box is not the answer, and a draft in it is put back as it was', async() => {
  const draft = `Half a comment, with ${ ASSET('old-3') }`;
  const bottom = new FakeBox('Leave a comment', { value: draft });
  const restore = page({ boxes: [bottom] });

  bottom.onPaste = () => setTimeout(() => {
    bottom.value = `${ draft }\n![pic.png](${ ASSET('new-4') })`;
  }, 50);
  try {
    assert.equal(await GITHUB_UPLOAD_REACT({ b64, name: 'pic.png', ct: 'image/png' }), ASSET('new-4'));
    assert.equal(bottom.value, draft);
  } finally {
    restore();
  }
});

test('the React upload: a failure the box reports is an error at once, and the box is still put back', async() => {
  const bottom = new FakeBox('Leave a comment');
  const restore = page({ boxes: [bottom] });
  const started = Date.now();

  bottom.onPaste = () => {
    bottom.value = '<!-- Failed to upload "pic.png" -->';
  };
  try {
    await assert.rejects(GITHUB_UPLOAD_REACT({ b64, name: 'pic.png', ct: 'image/png' }), /the comment box did not upload it \(<!-- Failed to upload "pic\.png" -->\)/);
    assert.ok(Date.now() - started < 2000, 'not after a wait');
    assert.equal(bottom.value, '');
  } finally {
    restore();
  }
});

// ── Nothing posted while uploading ────────────────────────────────────────────────────────────

test('the tab holds back every write to GitHub but the upload\'s own, and lets reads and the asset store through', () => {
  const held = [
    ['POST', 'https://github.com/_graphql'],
    ['POST', 'https://github.com/rancher/dashboard/pull/19786/comments'],
    ['POST', 'https://github.com/rancher/dashboard/pull/19786/review_comment/create'],
    ['PUT', 'https://github.com/rancher/dashboard/pull/19786/reviews'],
    ['POST', 'https://api.github.com/repos/rancher/dashboard/pulls/19786/reviews'],
    ['PATCH', 'https://api.github.com/repos/rancher/dashboard/issues/comments/1'],
    ['DELETE', 'https://github.com/rancher/dashboard/pull/19786/comments/1'],
    ['POST', 'https://github.com/uploads-but-not/upload/x'],
  ];
  const sent = [
    ['GET', 'https://github.com/rancher/dashboard/pull/19786'],
    ['GET', 'https://github.com/_graphql?body=x'],
    ['POST', 'https://github.com/upload/policies/assets'],
    ['PUT', 'https://github.com/upload/assets/123'],
    ['POST', 'https://github-production-user-asset-6210df.s3.amazonaws.com/'],
    ['POST', 'https://collector.github.com/github/collect'],
    ['OPTIONS', 'https://api.github.com/x'],
  ];

  assert.deepEqual(held.filter(([method, url]) => !githubUploadHeld({ method, url })), [], 'all held');
  assert.deepEqual(sent.filter(([method, url]) => githubUploadHeld({ method, url })), [], 'none held');
});

// ── uploadToGithub, over a fake browser ───────────────────────────────────────────────────────

/** A top-level function of a source, from its head to the brace that closes it at the start of a line. */
function fnOf(text, head) {
  const start = text.indexOf(head);

  assert.ok(start >= 0, `${ head } is there`);

  return text.slice(start, text.indexOf('\n}\n', start) + 2);
}

/**
 * server.mjs's uploadToGithub with the browser faked: `probes` are what the page answers, one a poll (the
 * last repeats), and the uploaders answer their own names. Everything sent to the tab is in `sent`.
 */
function uploadRig(probes) {
  const sent = [];
  const listeners = {};
  const closed = [];
  const used = [];
  const asked = [];
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'upload-')), 'pic.png');
  let polls = 0;

  fs.writeFileSync(file, 'a png');
  const stubs = {
    fs,
    path,
    uploadCache:   new Map(),
    UPLOAD_TYPES:  { '.png': 'image/png' },
    extOf:         (f) => path.extname(f),
    cdpBase:       async() => 'http://browser',
    fetch:         async(url, opts) => {
      if (/\/json\/new/.test(url)) {
        sent.push(['open', url.split('?')[1], opts?.method]);

        return { ok: true, json: async() => ({ id: 'tab1', webSocketDebuggerUrl: 'ws://x' }) };
      }
      closed.push(url);

      return { ok: true };
    },
    cdpSession: () => ({
      on:    (method, fn) => {
        listeners[method] = fn;
      },
      send:  async(method, params) => {
        sent.push([method, params?.url || '']);

        return {};
      },
      close: () => sent.push(['close']),
    }),
    githubUploadGuard,
    GITHUB_UPLOAD_PROBE,
    UPLOAD_IN_PAGE:      'classic-uploader',
    GITHUB_UPLOAD_REACT: 'react-uploader',
    evaluate:            async(session, fn, arg) => {
      if (fn === GITHUB_UPLOAD_PROBE) {
        return probes[Math.min(polls++, probes.length - 1)];
      }
      if (typeof fn === 'string') {
        used.push([fn, arg.name, arg.ct, Buffer.from(arg.b64, 'base64').toString()]);

        return ASSET(fn);
      }

      return { title: 'Some pull request', url: 'https://github.com/rancher/dashboard/pull/19786', login: false, notFound: false };
    },
    githubSigninAsk: async(...args) => asked.push(args),
    githubSigninWho: () => 'who',
    setTimeout:      (fn) => setImmediate(fn),
  };
  const { uploadToGithub } = new Function(...Object.keys(stubs), `${ fnOf(server, 'async function uploadToGithub(') }\nreturn { uploadToGithub };`)(...Object.values(stubs));

  return {
    run: () => uploadToGithub(file, 'https://github.com/rancher/dashboard/pull/19786'), sent, listeners, closed, used, asked, polls: () => polls,
  };
}

const LOADED = { loaded: true, signedOut: false };

test('uploadToGithub: the tab refuses GitHub writes before it loads the page, uses the React box where React has it, and closes', async() => {
  const rig = uploadRig([{ mode: '', box: false, loaded: false }, { mode: '', box: true, ...LOADED }, { mode: 'react', box: true, ...LOADED }]);

  assert.deepEqual(await rig.run(), { href: ASSET('react-uploader'), cached: false });
  assert.deepEqual(rig.used, [['react-uploader', 'pic.png', 'image/png', 'a png']]);
  const order = rig.sent.map(([what]) => what);

  assert.deepEqual(rig.sent[0], ['open', 'about:blank', 'PUT'], 'a blank tab, so nothing loads before the filter');
  assert.ok(order.indexOf('Fetch.enable') < order.indexOf('Page.navigate'), order.join(' '));
  assert.deepEqual(rig.sent.find(([what]) => what === 'Page.navigate'), ['Page.navigate', 'https://github.com/rancher/dashboard/pull/19786']);
  assert.ok(order.includes('close'));
  assert.deepEqual(rig.closed, ['http://browser/json/close/tab1']);

  // What the tab asks to send: a write to GitHub is failed in the tab, the upload's own goes on.
  rig.listeners['Fetch.requestPaused']({ requestId: 'r1', request: { method: 'POST', url: 'https://github.com/_graphql' } });
  rig.listeners['Fetch.requestPaused']({ requestId: 'r2', request: { method: 'POST', url: 'https://github.com/upload/policies/assets' } });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(rig.sent.slice(-2), [['Fetch.failRequest', ''], ['Fetch.continueRequest', '']]);
});

test('uploadToGithub: a page that still has the classic uploader gets the classic upload', async() => {
  const rig = uploadRig([{ mode: 'classic', box: false, ...LOADED }]);

  assert.equal((await rig.run()).href, ASSET('classic-uploader'));
  assert.deepEqual(rig.used.map(([fn]) => fn), ['classic-uploader']);
});

test('uploadToGithub: a loaded, signed-in page with neither uploader stops within seconds and says so, uploading nothing', async() => {
  const rig = uploadRig([{ mode: '', box: false, ...LOADED }]);

  await assert.rejects(rig.run(), (e) => {
    assert.match(e.message, /^GitHub's uploader is not on https:\/\/github\.com\/rancher\/dashboard\/pull\/19786 - it ended on/);
    assert.match(e.message, /The browser is signed in, and this page has no uploader\.$/);

    return true;
  });
  assert.equal(rig.polls(), 4, 'three seconds\' grace after the first look, not a minute');
  assert.deepEqual(rig.used, []);
  assert.deepEqual(rig.asked, [], 'and nobody is asked to sign in');
  assert.deepEqual(rig.closed, ['http://browser/json/close/tab1']);
});

test('uploadToGithub: signed out still says so as soon as the page is in', async() => {
  const rig = uploadRig([{ mode: '', box: false, loaded: true, signedOut: true }]);

  await assert.rejects(rig.run(), /The shared GitHub browser is signed out of GitHub, so pic\.png could not be uploaded and nothing was submitted/);
  assert.equal(rig.polls(), 1);
  assert.equal(rig.asked.length, 1);
});

// ── The submit says which upload it is on ─────────────────────────────────────────────────────

test('the submit records which upload of how many is going in its pending record, and the record the review is posted with has none', async() => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'upload-progress-'));
  const docs = reviewDocsFor({
    fs, path, root: () => root, workspacesRoot: () => root, workspaceRepo: () => '', defaultRepo: REPO, now: () => Date.parse('2026-12-09T12:00:00Z'),
  });
  const comment = (id, attachments) => ({
    id, pr: 7, path: 'shell/a.js', line: 2, start_line: null, side: 'RIGHT', body: `finding ${ id }`, status: 'approved', author: 'agent', attachments, created_at: `2026-12-09T10:0${ id }:00Z`, updated_at: '', submitted_at: null,
  });
  const seen = [];
  let posted = null;

  try {
    docs.write(REPO, 7, 'comments.json', [
      comment(1, [{ path: 'a/one.png' }]),
      comment(2, [{ path: 'a/notes.log' }, { path: 'a/two.png' }, { path: 'a/three.webm' }]),
      comment(3, []),
    ]);
    const { submit } = reviewSubmitFor({
      docs,
      hash:     (t) => crypto.createHash('sha256').update(t).digest('hex'),
      files:    async() => [{ filename: 'shell/a.js', patch: '@@ -1,3 +1,4 @@\n line one\n+line two\n line three\n line four' }],
      reviews:  async() => [],
      post:     async(repo, num, body) => {
        posted = docs.read(REPO, 7, 'submit.json').pending;

        return { id: 1, html_url: 'https://github.com/x', body: body.body, submitted_at: '2026-12-09T12:00:00Z' };
      },
      evidence: (a) => ({ name: a.path.split('/').pop(), kind: /\.png$/.test(a.path) ? 'image' : /\.webm$/.test(a.path) ? 'video' : 'text', file: `/w/${ a.path }` }),
      readText: () => 'a log',
      upload:   async(file) => {
        const { uploading, ...rest } = docs.read(REPO, 7, 'submit.json').pending;

        // The record is the submission's as it was, plus the count: nothing that says it was posted.
        assert.deepEqual(Object.keys(rest).sort(), ['at', 'event', 'ids', 'key']);
        seen.push(uploading);

        return ASSET(path.basename(file));
      },
    });
    const done = await submit({ repo: REPO, num: 7 });

    assert.equal(done.posted, 3);
    assert.deepEqual(seen, [{ n: 1, of: 3, name: 'one.png' }, { n: 2, of: 3, name: 'two.png' }, { n: 3, of: 3, name: 'three.webm' }], 'the log is inlined, not counted');
    assert.equal(posted.uploading, undefined, 'posting is not uploading');
    assert.ok(posted.postedAt);
    assert.deepEqual(docs.read(REPO, 7, 'submit.json').pending, null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ── The page: the post button says which upload it is on ──────────────────────────────────────

test('the page: the composite carries the upload in flight from the review document, and the post button and the PR view\'s face say it', async() => {
  const { prCompose } = await import('../pr-frames.mjs');
  const item = { kind: 'pr', detail: { meta: { number: 7 } } };
  const doc = (pending) => ({ comments: [], replyDrafts: [], run: null, submit: { pending, last: null } });

  assert.deepEqual(prCompose(item, doc({ key: 'k', ids: [1], uploading: { n: 2, of: 4, name: 'x.png' } }), 'me').uploading, { n: 2, of: 4, name: 'x.png' });
  assert.equal(prCompose(item, doc({ key: 'k', ids: [1], postedAt: 't' }), 'me').uploading, null, 'posting, not uploading');
  assert.equal(prCompose(item, doc(null), 'me').uploading, null);
  assert.equal(prCompose(item, undefined, 'me').uploading, null);

  const section = fs.readFileSync(path.join(here, '..', 'components', 'review', 'FindingsSection.vue'), 'utf8');
  const label = section.slice(section.indexOf('    postingLabel() {'), section.indexOf('\n    },\n', section.indexOf('    postingLabel() {')));
  const postingLabel = new Function('it', `${ label.replace('    postingLabel() {', '').replace(/this\.it/g, 'it') }`);

  assert.equal(postingLabel({ uploading: { n: 2, of: 4, name: 'x.png' } }), 'Uploading 2 of 4…');
  assert.equal(postingLabel({ uploading: null }), 'Posting…');
  assert.equal(postingLabel(null), 'Posting…');
  assert.match(section, /\{\{ posting \? postingLabel : shipping \? 'Approving…' : decideFace\.label \}\}/);
  const pr = fs.readFileSync(path.join(here, '..', 'components', 'WorkspacePr.vue'), 'utf8');

  assert.match(pr, /if \(findingsRef\.value\?\.posting\) \{\n\s+return findingsRef\.value\.postingLabel \|\| 'Posting…';/);
});
