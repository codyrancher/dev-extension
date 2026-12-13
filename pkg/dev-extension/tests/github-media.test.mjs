// GitHub attachments in a rendered body (workspace-rail.ts renderBody): a recording drawn as a player, a picture as a
// picture, and anything that cannot be shown as a named link to it on GitHub, never a bare address or an empty frame.
// The case: rancher/security-ui-exts#879 on 2026-12-04, whose drafted reply carried a bare recording that the Replies
// tab drew as its address, because nothing asked what the drafts' attachments were.
//
// workspace-rail.ts is loaded as node strips its types, with the real markdown (components/pr/diff.ts, marked) and its
// page-only imports pointed at stubs, as tests/workspace-rail-shared.test.mjs does.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'github-media-'));
const write = (file, text) => fs.writeFileSync(path.join(dir, file), text);
const real = (file) => pathToFileURL(path.join(PKG, file)).href;

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

write('reviews.mjs', `
export const DEFAULT_REPO = 'rancher/dashboard';
export const prDetail = async() => null;
export const prReviews = async() => [];
export const commitsDiff = async() => ({ files: [] });
export const ciFailures = async() => ({ checks: [] });
export const ghAssetUrl = (u) => '/gh-asset?url=' + encodeURIComponent(u);
export const ghAssetKind = async() => '';
export const artifactUrl = (n, p) => '/artifact/' + p;
export const devApiUrl = (p) => p;
`);
write('stubs.mjs', `
export const issueBody = async() => null;
export async function readInWorkspace() { throw new Error('no exec here'); }
export const latestAgentReport = async() => null;
export const devFetch = async() => { throw new Error('no HTTP here'); };
export const workspaceMediaListUrl = (w) => '/media/' + w;
export const workspaceMediaFileUrl = (w, f) => '/media/' + w + '/' + f;
export const artifactKind = () => 'file';
export const jiraDetail = async() => null;
export const jiraProposal = async() => null;
export function jiraBase() { return 'https://jira.test'; }
export const FINDINGS_SECTIONS = [];
export const repliesTally = () => null;
export const itemTally = () => null;
export const isBot = () => false;
export const repoOf = () => 'rancher/dashboard';
export const STAGE_LABELS = {};
`);
const pointTo = {
  './reviews':                  './reviews.mjs',
  './http':                     './reviews.mjs',
  './review-findings':          './stubs.mjs',
  './github':                   './stubs.mjs',
  './workspace-tools':          './stubs.mjs',
  './components/pr/diff':       real('components/pr/diff.ts'),
  './components/pr/pr-view.mjs': real('components/pr/pr-view.mjs'),
  './conversations':            './stubs.mjs',
  './api':                      './stubs.mjs',
  './workspace-status':         './stubs.mjs',
  './artifact-kind':            './stubs.mjs',
  './jira':                     './stubs.mjs',
  './read-pacing.mjs':          real('read-pacing.mjs'),
  './jira-steps.mjs':           real('jira-steps.mjs'),
  './chat-state.mjs':           real('chat-state.mjs'),
  './rail-titles.mjs':          real('rail-titles.mjs'),
  './review-prompt.mjs':        real('review-prompt.mjs'),
};
const pointed = (text, map) => Object.entries(map).reduce((t, [from, to]) => t.replaceAll(`from '${ from }'`, `from '${ to }'`), text);

write('workspace-rail.ts', pointed(fs.readFileSync(path.join(PKG, 'workspace-rail.ts'), 'utf8'), pointTo));
const {
  renderBody, assetUrls, bodyAssetUrls, assetName,
} = await import(pathToFileURL(path.join(dir, 'workspace-rail.ts')).href);

const VIDEO = 'https://github.com/user-attachments/assets/5c81d9dc-07b3-47ff-8d24-9639bf8b62b9';
const IMAGE = 'https://github.com/user-attachments/assets/beee6618-a691-4be5-8cef-46cad16ed49a';
const proxied = (u) => `/gh-asset?url=${ encodeURIComponent(u) }`;
/** The address left as a link of its own text: what the person saw on the Replies tab. */
const bareLink = (u) => new RegExp(`>${ u.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&') }</a>`);
const player = (html) => /<span class="md-video" role="button"[^>]*data-video="([^"]*)"[^>]*data-name="([^"]*)"[^>]*data-type="([^"]*)"/.exec(html);

test('a bare recording on a line of its own, as #879 posted it, is a player with a hidden way to it on GitHub', () => {
  const body = 'Mentioning only if you want to fix a11y problems.\n\nConfirming Allow removes the row\'s Allow button (WCAG 2.4.3).\n\n' + VIDEO;
  const html = renderBody(body, { [VIDEO]: 'video/webm' });
  const [, src, name, type] = player(html) || [];

  assert.equal(src, proxied(VIDEO));
  assert.equal(name, '5c81d9dc-07b3-47ff-8d24-9639bf8b62b9.webm');
  assert.equal(type, 'video/webm', 'the type UiRichText asks canPlayType about');
  assert.match(html, /<video src="[^"]+#t=2" preload="metadata" muted playsinline><\/video>/, 'a still that loads only its metadata');
  assert.match(html, /<span class="md-video__fallback" hidden><a class="md-media-fallback" target="_blank" rel="noopener" href="https:\/\/github\.com\/user-attachments\/assets\/5c81d9dc[^"]*"><span class="md-media-fallback__label">Open the video on GitHub<\/span><span class="md-media-fallback__name">5c81d9dc-07b3-47ff-8d24-9639bf8b62b9\.webm<\/span><\/a><\/span>/);
  assert.doesNotMatch(html, bareLink(VIDEO));
});

test('a bare recording right under text, and one with punctuation after it, are players too', () => {
  for (const body of [`See the recording:\n${ VIDEO }`, `Recorded here: ${ VIDEO }.`, `(${ VIDEO })`, `${ VIDEO } `, `${ VIDEO },`]) {
    const urls = assetUrls(body);

    assert.deepEqual(urls, [VIDEO], `the address asked about, without what follows it: ${ body }`);
    const html = renderBody(body, { [urls[0]]: 'video/webm' });

    assert.ok(player(html), `a player for ${ JSON.stringify(body) }`);
    assert.doesNotMatch(html, bareLink(VIDEO));
  }
});

test('a recording in a named link, or in image syntax, is a player with that name', () => {
  const linked = player(renderBody(`[demo-issue.webm](${ VIDEO })`, { [VIDEO]: 'video/webm' }));
  const imaged = renderBody(`![demo-changes.webm](${ VIDEO })`, { [VIDEO]: 'video/webm' });

  assert.equal(linked?.[2], 'demo-issue.webm');
  assert.equal(player(imaged)?.[2], 'demo-changes.webm');
  assert.doesNotMatch(imaged, /<img/, 'not a broken picture of a recording');
  // A name with a quote in it cannot leave its attribute.
  assert.match(renderBody(`[a"b.webm](${ VIDEO })`, { [VIDEO]: 'video/mp4' }), /data-name="a&quot;b\.webm"/);
});

test('what dev-api said each attachment is decides what is drawn: picture, player, or a named link to GitHub', () => {
  const draw = (kind) => renderBody(VIDEO, kind === undefined ? {} : { [VIDEO]: kind });
  const way = (html) => /<a class="md-media-fallback"[^>]*href="([^"]+)"><span class="md-media-fallback__label">([^<]+)<\/span><span class="md-media-fallback__name">([^<]+)<\/span><\/a>/.exec(html)?.slice(1);

  assert.ok(player(draw('video/webm')), 'video: the player');
  assert.match(draw('image/png'), new RegExp(`<a target="_blank" rel="noopener" href="${ VIDEO }"><img src="${ proxied(VIDEO).replace(/[?]/g, '\\?') }" alt="attachment" loading="lazy"></a>`), 'image: the picture');
  assert.deepEqual(way(draw('too-large video/webm')), [VIDEO, 'Open the video on GitHub', '5c81d9dc-07b3-47ff-8d24-9639bf8b62b9.webm'], 'too large: the way to it');
  assert.ok(!player(draw('too-large video/webm')));
  assert.deepEqual(way(draw('too-large image/png')), [VIDEO, 'Open the image on GitHub', '5c81d9dc-07b3-47ff-8d24-9639bf8b62b9']);
  assert.deepEqual(way(draw('failed')), [VIDEO, 'Open the attachment on GitHub', '5c81d9dc-07b3-47ff-8d24-9639bf8b62b9'], 'failed: the way to it');
  assert.deepEqual(way(draw(undefined)), [VIDEO, 'Open the attachment on GitHub', '5c81d9dc-07b3-47ff-8d24-9639bf8b62b9'], 'not asked yet: the way to it');
  for (const kind of ['video/webm', 'image/png', 'too-large video/webm', 'failed', undefined]) {
    assert.doesNotMatch(draw(kind), bareLink(VIDEO), `never the bare address (${ kind })`);
  }
  // A named link to a file dev-api could not read is already a way to it, and stays as written.
  assert.match(renderBody(`[the log](${ VIDEO })`, { [VIDEO]: 'failed' }), new RegExp(`<a target="_blank" rel="noopener" href="${ VIDEO }">the log</a>`));
});

test('pictures keep working, and addresses that are not attachments are left alone', () => {
  for (const kinds of [{ [IMAGE]: 'image/png' }, {}, { [IMAGE]: 'failed' }]) {
    assert.match(renderBody(`![comment-2-masthead-mismatch.png](${ IMAGE })`, kinds), new RegExp(`<img src="${ proxied(IMAGE).replace(/[?]/g, '\\?') }" loading="lazy" alt="comment-2-masthead-mismatch\\.png">`));
  }
  const raw = 'https://raw.githubusercontent.com/rancher/dashboard/master/demo.webm';

  assert.match(renderBody(raw, {}), bareLink(raw));
  assert.match(renderBody('https://example.com/a.webm', {}), bareLink('https://example.com/a.webm'));
});

test('every body a pull request is drawn with is asked about: the drafted replies and the findings as well', () => {
  const at = (id) => `https://github.com/user-attachments/assets/${ id }`;
  const d = {
    meta:           { body: `Before:\n\n${ at('a1') }` },
    reviews:        [{ body: at('r1') }],
    reviewComments: [{ body: at('c1') }],
    discussion:     [{ body: at('d1') }],
    replyDrafts:    [{ body: `is this expected?\n\n${ at('3d5e5fba-2f97-4271-a1fa-940e8852a0ad') }` }],
    localComments:  [{ body: `${ at('f1') }.` }],
  };

  assert.deepEqual(bodyAssetUrls(d), [at('a1'), at('r1'), at('c1'), at('d1'), at('3d5e5fba-2f97-4271-a1fa-940e8852a0ad'), at('f1')]);
  assert.deepEqual(bodyAssetUrls(d, [{ body: at('g1') }]).slice(0, 2), [at('a1'), at('g1')], 'GitHub\'s own reviews in place of the store\'s');
  assert.deepEqual(bodyAssetUrls(null), []);
  // The four places that ask, ask with it.
  for (const file of ['components/WorkspacePr.vue', 'components/ApprovalDetails.vue']) {
    assert.match(fs.readFileSync(path.join(PKG, file), 'utf8'), /bodyAssetUrls\(/, file);
  }
  assert.equal(fs.readFileSync(path.join(PKG, 'workspace-rail.ts'), 'utf8').match(/= bodyAssetUrls\(d\)/g)?.length, 2, 'the rail\'s read and its recompose');
});

test('assetName: the file name an attachment has, with its type\'s extension when the address has none', () => {
  assert.equal(assetName(VIDEO, 'video/webm'), '5c81d9dc-07b3-47ff-8d24-9639bf8b62b9.webm');
  assert.equal(assetName(VIDEO, 'video/quicktime'), '5c81d9dc-07b3-47ff-8d24-9639bf8b62b9.mov');
  assert.equal(assetName(VIDEO, ''), '5c81d9dc-07b3-47ff-8d24-9639bf8b62b9');
  assert.equal(assetName('https://private-user-images.githubusercontent.com/1/2-abc.webm?jwt=x', 'video/webm'), '2-abc.webm');
});

test('ghAssetKind: dev-api\'s meta answer as the outcome renderBody draws, asked once per address', async() => {
  const source = fs.readFileSync(path.join(PKG, 'reviews.ts'), 'utf8');
  const fn = /export function ghAssetKind[\s\S]*?\n}\n/.exec(source)?.[0];

  assert.ok(fn, 'ghAssetKind in reviews.ts');
  write('asset-kind.ts', `type Json = any;\nconst assetKinds = new Map<string, Promise<string>>();\nlet answer: (path: string) => Promise<Json>;\nexport const answerWith = (f: (path: string) => Promise<Json>) => { answer = f; };\nconst api = (path: string) => answer(path);\n${ fn }`);
  const { answerWith, ghAssetKind } = await import(pathToFileURL(path.join(dir, 'asset-kind.ts')).href);
  const asked = [];
  const answers = {
    v: { type: 'video/webm', size: 947317, tooBig: false },
    i: { type: 'image/png', size: 97664, tooBig: false },
    big: { type: 'video/mp4', size: 9_000_000, tooBig: true },
    none: { type: '' },
  };

  answerWith(async(p) => {
    const url = decodeURIComponent(/url=(.*)$/.exec(p)[1]);

    asked.push(url);
    if (!answers[url]) {
      throw new Error('GitHub asset: the shared browser did not finish loading the attachment');
    }

    return answers[url];
  });
  assert.equal(await ghAssetKind('v'), 'video/webm');
  assert.equal(await ghAssetKind('i'), 'image/png');
  assert.equal(await ghAssetKind('big'), 'too-large video/mp4');
  assert.equal(await ghAssetKind('none'), 'failed');
  assert.equal(await ghAssetKind('504'), 'failed');
  assert.equal(await ghAssetKind('v'), 'video/webm');
  assert.deepEqual(asked, ['v', 'i', 'big', 'none', '504']);
});

// UiRichText's half: the way out shown when this browser cannot play the recording or it fails to load, and a press
// nothing above took playing it here. Its script, loaded with its Vue imports stubbed, run against a small fake DOM.
const rich = fs.readFileSync(path.join(PKG, 'ui/base/UiRichText.vue'), 'utf8');

write('vue.mjs', 'export const h = () => null; export const render = () => {};');
write('copy.mjs', 'export const decorateCopyBlocks = () => [];');
write('rich.mjs', /<script>([\s\S]*?)<\/script>/.exec(rich)[1]
  .replace(/from 'vue'/, 'from \'./vue.mjs\'').replace(/import UiButton from '.\/UiButton.vue';/, 'const UiButton = {};')
  .replace(/import UiCopyButton from '.\/UiCopyButton.vue';/, 'const UiCopyButton = {};').replace(/from '..\/copy.mjs'/, 'from \'./copy.mjs\''));
const { default: UiRichText } = await import(pathToFileURL(path.join(dir, 'rich.mjs')).href);
const m = UiRichText.methods;

/** A recording's frame as videoFrame draws it, enough of it for these methods. */
function frame({ type = 'video/webm', plays = 'maybe', alt = '' } = {}) {
  const video = {
    tagName: 'VIDEO', controls: false, muted: true, src: '/gh-asset?url=x#t=2', played: 0, error: null, canPlayType: (t) => (t === type ? plays : ''),
    play() {
      this.played++;

      return Promise.resolve();
    },
  };
  const way = { hidden: true, dataset: {} };
  const mark = { removed: false, remove() { this.removed = true; } };
  const attrs = { role: 'button', tabindex: '0', title: 'Play the recording' };
  const f = {
    dataset: { type, video: '/gh-asset?url=x', ...(alt ? { alt } : {}) }, isConnected: true, replacedWith: null, attrs, classes: new Set(['md-video']),
    classList: { contains: (c) => f.classes.has(c), add: (c) => f.classes.add(c) },
    removeAttribute: (a) => delete attrs[a],
    querySelector: (s) => ({ video, ':scope > video': video, ':scope > .md-video__fallback': way, ':scope > .md-video__play': mark }[s] || null),
    replaceWith(el) {
      f.replacedWith = el; f.isConnected = false;
    },
    matches: (s) => s === '.md-video[data-video]',
    closest: (s) => (/^\.md-video/.test(s) ? f : null),
  };

  video.closest = f.closest;

  return { f, video, way, mark };
}
const vm = (frames) => ({ ...Object.fromEntries(Object.entries(m).map(([k, fn]) => [k, fn])), $refs: { body: { querySelectorAll: () => frames } } });

test('UiRichText: a recording this browser cannot play (WebM on an iPhone) is its way to GitHub at once', () => {
  const iphone = frame({ plays: '' });
  const chrome = frame({ plays: 'maybe' });
  const self = vm([iphone.f, chrome.f]);

  self.checkMedia();
  assert.equal(iphone.f.replacedWith, iphone.way);
  assert.equal(iphone.way.hidden, false);
  assert.equal(chrome.f.replacedWith, null, 'one it can play stays a player');
});

test('UiRichText: a recording with no other address that fails to load, the still or the player in it, becomes its way to GitHub', () => {
  const { f, video, way } = frame();
  const self = vm([f]);

  video.error = { code: 2, message: 'MEDIA_ELEMENT_ERROR: network error' };
  self.onMediaError({ target: video });
  assert.equal(f.replacedWith, way);
  assert.equal(way.dataset.error, '2 MEDIA_ELEMENT_ERROR: network error', 'why, on the link, for the next person who asks');
  const img = frame();

  self.onMediaError({ target: { tagName: 'IMG', closest: img.f.closest } });
  assert.equal(img.f.replacedWith, null, 'a picture is not a recording');
});

// rancher/dashboard#20052 on 2026-12-09: both recordings in the description were links on a phone. Each frame had one
// address, dev-api's copy through Rancher's proxy, and one failed load of the still made it the link before anyone pressed
// play. GitHub's own address plays for an anonymous browser (measured: a 302 to a signed file served as video/webm in
// ranges), so it is the second address, and the link is what is left only when both fail.
test('a GitHub recording carries GitHub\'s own address as its second; a recording of the agent\'s own has none', () => {
  const html = renderBody(`Before:\n\n${ VIDEO }`, { [VIDEO]: 'video/webm' });

  assert.equal(/data-video="([^"]*)"/.exec(html)?.[1], proxied(VIDEO), 'dev-api\'s copy first: it also reads private attachments');
  assert.equal(/data-alt="([^"]*)"/.exec(html)?.[1], VIDEO);
  const own = renderBody('[[attach:demo.webm]]', {}, { pr: 7, attachments: [{ name: 'demo.webm', path: 'verify/demo.webm', kind: 'video', found: true }] });

  assert.ok(player(own), 'the agent\'s recording is a player');
  assert.doesNotMatch(own, /data-alt=/, 'with nothing else to try');
});

test('UiRichText: a recording that fails to load plays from its second address, once, and only then is the link', () => {
  const { f, video, way } = frame({ alt: VIDEO });
  const self = vm([f]);

  video.error = { code: 4, message: 'MEDIA_ELEMENT_ERROR: Format error' };
  self.onMediaError({ target: video });
  assert.equal(f.replacedWith, null, 'still a player');
  assert.equal(video.src, `${ VIDEO }#t=2`, 'the still, from GitHub');
  assert.equal(f.dataset.video, VIDEO, 'what a press, or Fill screen, plays');
  assert.equal(f.dataset.alt, undefined, 'tried once');
  assert.equal(video.played, 0, 'a still is not played');

  self.onMediaError({ target: video });
  assert.equal(f.replacedWith, way, 'both failed: the link');
  assert.equal(way.hidden, false);
  assert.equal(way.dataset.error, '4 MEDIA_ELEMENT_ERROR: Format error');

  const playing = frame({ alt: VIDEO });

  playing.f.classes.add('md-video--inline');
  self.onMediaError({ target: playing.video });
  assert.equal(playing.video.src, VIDEO, 'a pressed recording, from the start');
  assert.equal(playing.video.played, 1, 'and on playing');
  assert.equal(playing.f.replacedWith, null);
});

test('UiRichText: a press nothing above took plays the recording here, with controls, inline; a taken one is left alone', async() => {
  const tick = () => new Promise((r) => setTimeout(r, 5));
  const free = frame();
  const self = vm([free.f]);

  self.onMediaPress({ type: 'click', target: free.f, defaultPrevented: false });
  await tick();
  assert.equal(free.video.controls, true);
  assert.equal(free.video.muted, false);
  assert.equal(free.video.src, '/gh-asset?url=x', 'from the start, not the still\'s #t=2');
  assert.equal(free.video.played, 1);
  assert.ok(free.f.classes.has('md-video--inline'));
  assert.equal(free.mark.removed, true);
  assert.deepEqual(free.f.attrs, {}, 'no longer a button: the player\'s own controls are');

  const taken = frame();
  const press = { type: 'click', target: taken.f, defaultPrevented: false };

  self.onMediaPress(press);
  press.defaultPrevented = true; // the rail mounted its VideoPlayer in the same dispatch
  await tick();
  assert.equal(taken.video.played, 0);
  assert.equal(taken.video.controls, false);

  const keyed = frame();
  let stopped = false;

  self.onMediaKey({ type: 'keydown', key: ' ', target: keyed.f, defaultPrevented: false, preventDefault: () => { stopped = true; } });
  await tick();
  assert.ok(stopped, 'Space does not scroll the page');
  assert.equal(keyed.video.played, 1);
});

test('UiRichText: the media checks run after every render, and the listeners are on both bodies', () => {
  assert.match(rich, /mounted\(\) \{[\s\S]*?this\.decorate\(\);\n\s+this\.checkMedia\(\);/);
  assert.match(rich, /updated\(\) \{\n\s+this\.decorate\(\);\n\s+this\.checkMedia\(\);/);
  assert.equal(rich.match(/@click="onMediaPress"\n\s+@keydown="onMediaKey"\n\s+@error\.capture="onMediaError"/g)?.length, 2);
  assert.match(rich, /:deep\(\.md-media-fallback\) \{/);
});
