// A pull request's description, a comment or an issue, drawn as GitHub draws it (components/pr/md-html.mjs, through
// components/pr/diff.ts renderMd with the real marked). The case: the person on 2026-12-06, "The pr summary needs to
// improve rendering". Every `<img>` screenshot, every `<details>` and its summary, Dependabot's release notes and `<br>`
// were dropped (marked 4 hands `html` a string, read as a token's `raw`); task lists drew a bullet and a box; and a
// `> [!WARNING]` was its brackets.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  allowHtml, finishMd, githubRefs, safeUrl,
} from '../components/pr/md-html.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const { renderMd } = await import(pathToFileURL(path.join(PKG, 'components/pr/diff.ts')).href);
const rich = fs.readFileSync(path.join(PKG, 'ui/base/UiRichText.vue'), 'utf8');
const md = (text) => renderMd(text, 'rancher/dashboard');

test('the author\'s HTML is kept as GitHub keeps it: pictures with their size, folded sections, line breaks, small print', () => {
  const html = md('<img width="941" height="1579" alt="Screenshot" src="https://github.com/user-attachments/assets/b4adbe5a" />\nline one<br>two <sub>small</sub> <kbd>Ctrl</kbd>');

  assert.match(html, /<img width="941" height="1579" alt="Screenshot" src="https:\/\/github\.com\/user-attachments\/assets\/b4adbe5a">/);
  assert.match(html, /line one<br>two <sub>small<\/sub> <kbd>Ctrl<\/kbd>/);
  // Dependabot's release notes: one HTML block, markdown inside it left as written.
  const notes = md('<details>\n<summary>Release notes</summary>\n<p><em>Sourced from <a href="https://github.com/o/r/releases">releases</a>.</em></p>\n</details>');

  assert.match(notes, /<details>\n<summary>Release notes<\/summary>\n<p><em>Sourced from <a target="_blank" rel="noopener" href="https:\/\/github\.com\/o\/r\/releases">releases<\/a>\.<\/em><\/p>\n<\/details>/);
});

test('<details>: closed until pressed, its summary kept, markdown inside it rendered, `open` kept, and a list item may hold one', () => {
  const html = md('1. Create this policy:\n   <details><summary>ValidatingAdmissionPolicy</summary>\n\n   ```yaml\n   kind: ValidatingAdmissionPolicy\n   ```\n   </details>\n2. Next');

  assert.match(html, /<li>Create this policy:\n?<details><summary>ValidatingAdmissionPolicy<\/summary>\n*<pre><code class="language-yaml">kind: ValidatingAdmissionPolicy\n<\/code><\/pre>\n*<\/details>/);
  assert.doesNotMatch(html, /<details open/);
  assert.match(md('<details open>\n<summary>S</summary>\n\n**body**\n\n</details>'), /<details open>\n<summary>S<\/summary>\n+<p><strong>body<\/strong><\/p>\n<\/details>/);
  // UiRichText: the summary is a press away, a finger's reach on a phone.
  assert.match(rich, /:deep\(details > summary\) \{ display: list-item; cursor: pointer; \}/);
  assert.match(rich, /@media \(max-width: 760px\) \{\n\s+:deep\(details > summary\) \{ padding: var\(--dev-space-3\) 0; \}/);
});

test('nothing that runs, styles or forms gets through: scripts and styles go with their text, handlers, styles and inputs go', () => {
  const html = allowHtml('<script>alert(1)</script><style>p{}</style><textarea>t</textarea><div class="x" style="color:red" onclick="alert(1)" id="y">kept</div><input type="checkbox" checked><Component prop={x}>text</Component><iframe src="https://e.x"></iframe>');

  assert.equal(html, '<div>kept</div>text');
  assert.equal(allowHtml('<img src="https://e.x/a.png" onerror="alert(1)" style="x">'), '<img src="https://e.x/a.png">');
  assert.equal(allowHtml('<img alt="no address">'), '', 'a picture with nothing to show');
  assert.equal(allowHtml('<!-- hidden --><b>a < b</b>'), '<b>a &lt; b</b>');
  // A description cannot put a task box of its own in (pr-body.mjs numberTaskBoxes counts marked's only).
  assert.doesNotMatch(md('<input type="checkbox" data-task="0">\n\n- [ ] real'), /<input type="checkbox" data-task/);
  assert.equal((md('<input type="checkbox">\n\n- [ ] real').match(/<input/g) || []).length, 1);
});

test('links and pictures go only to http(s), or mailto for a link, however the scheme is spelled', () => {
  for (const bad of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'java\tscript:alert(1)', 'java&#x09;script:alert(1)', 'javascript&colon;alert(1)', 'vbscript:x', 'data:text/html,x']) {
    assert.doesNotMatch(allowHtml(`<a href="${ bad }">x</a>`), /href/, bad);
  }
  assert.equal(md('[x](javascript:alert(1))').includes('href'), false, 'marked keeps it; finishMd does not');
  assert.equal(md('![x](javascript:alert(1))').includes('<img'), false);
  assert.ok(safeUrl('mailto:a@b.c', 'a') && !safeUrl('mailto:a@b.c', 'img'));
  assert.ok(safeUrl('https://e.x') && safeUrl('../blob/main/x.md') && safeUrl('#top'));
  assert.match(allowHtml('<a title="t" href="https://e.x/?a=1&amp;b=2">ok</a>'), /^<a href="https:\/\/e\.x\/\?a=1&amp;b=2" title="t">ok<\/a>$/, 'the address first, its & kept escaped');
  assert.match(rich, /:deep\(\.md-doc a:not\(\[href\]\)\) \{ color: inherit; \}/);
  // Only in a GitHub document: the chat's path links have no address either, and keep the link color.
  assert.doesNotMatch(rich, /^\s*:deep\(a:not\(\[href\]\)\)/m);
});

test('task lists: the box takes the bullet\'s place, nested and loose items too, and other items keep their bullets', () => {
  const html = md('- [x] done\n- [ ] todo\n  - [ ] nested\n- plain');

  assert.match(html, /<li class="task-list-item"><input checked="" disabled="" type="checkbox"> done<\/li>/);
  assert.match(html, /<li class="task-list-item"><input disabled="" type="checkbox"> nested<\/li>/);
  assert.match(html, /<li>plain<\/li>/);
  assert.match(md('- [x] one\n\n- [ ] two'), /<li class="task-list-item"><p><input checked="" disabled="" type="checkbox">\s+one<\/p>/, 'a loose list');
  assert.doesNotMatch(md('```\n- [ ] in code\n```'), /task-list-item|<input/);
  assert.match(rich, /:deep\(li\.task-list-item\) \{ list-style: none; \}/);
  assert.match(rich, /:deep\(li\.task-list-item > input\[type='checkbox'\]\),\n\s+:deep\(li\.task-list-item > p:first-child > input\[type='checkbox'\]:first-child\) \{\n\s+margin: {9}0 var\(--dev-space-2\) 0 -20px;/);
});

test('code and tables scroll sideways in their own box, and code in a line wraps with the line', () => {
  assert.match(rich, /:deep\(pre\) \{\n\s+box-sizing: {4}border-box;\n\s+max-width: {5}100%;[\s\S]{0,260}overflow-x: {4}auto;/);
  assert.match(rich, /:deep\(table\) \{\n\s+display: {9}block;\n\s+max-width: {7}100%;\n\s+overflow-x: {6}auto;/);
  // Rancher's own `code` is a bordered inline-block with 5px padding: one box per cell, one inside every pre.
  assert.match(rich, /:deep\(code\) \{\n\s+display: {7}inline;\n\s+padding: {7}0 4px;\n\s+border: {8}0;/);
  assert.match(rich, /:deep\(pre code\) \{\n\s+padding: {7}0;\n\s+border-radius: 0;\n\s+background: {4}none;/);
  // A cell breaks between words only, so a wide table scrolls rather than squeezing a column to a letter a line.
  assert.match(rich, /:deep\(th\), :deep\(td\) \{[^}]*overflow-wrap: normal; word-break: normal; \}/);
  // Prose still wraps anywhere, so a long address cannot push a phone's page sideways.
  assert.match(rich, /\.ui-rich \{[^}]*overflow-wrap: anywhere;/);
  assert.match(rich, /:deep\(img\) \{\n\s+display: {8}inline-block;\n\s+vertical-align: middle;\n\s+max-width: {6}100%;\n\s+height: {9}auto;/);
  assert.match(md('| a | b |\n| --- | --- |\n| `x` | y |'), /<table>\n<thead>\n<tr>\n<th>a<\/th>/);
});

test('GitHub\'s alerts: `> [!WARNING]` is a quote with its kind as a title, on its own line or before the text', () => {
  assert.match(md('> [!WARNING]\n> <details>\n> <summary>Blocked</summary>\n>\n> text\n>\n> </details>'), /<blockquote class="md-alert md-alert--warning"><p class="md-alert__title">Warning<\/p>\n<details>/);
  assert.match(md('> [!NOTE]\n> Read this'), /<blockquote class="md-alert md-alert--note"><p class="md-alert__title">Note<\/p><p>Read this<\/p>/);
  assert.match(md('> [!NOTE] not an alert'), /<blockquote>\n<p>\[!NOTE\] not an alert/);
  assert.match(rich, /:deep\(\.md-alert__title\) \{ color: var\(--md-alert\); font-weight: 600; \}/);
});

test('every element closes inside the document: a stray end tag is dropped and an unclosed one is closed', () => {
  assert.equal(finishMd('<p>a</p></div></div><p>b</p>'), '<div class="md-doc"><p>a</p><p>b</p></div>');
  assert.equal(finishMd('<details><summary>s</summary><p>open</p>'), '<div class="md-doc"><details><summary>s</summary><p>open</p></details></div>');
  assert.equal(finishMd('<p>one<p>two'), '<div class="md-doc"><p>one<p>two</div>', 'a paragraph\'s end is implied, never added');
});

test('a pull request template: comments hidden, its sections headings a size apart, its blocks a step apart', () => {
  const body = '### Summary\nFixes #19718\n<!-- Define findings related to the feature or bug issue. -->\n\nText.\n\n### Checklist\n- [x] The PR has a Milestone <!-- The milestone should be assigned -->';
  const html = md(body);

  assert.doesNotMatch(html, /Define findings|milestone should be assigned|&lt;!--/);
  assert.match(html, /^<div class="md-doc"><h3 id="summary">Summary<\/h3>\n<p>Fixes <a href="https:\/\/github\.com\/rancher\/dashboard\/issues\/19718" [^>]+>#19718<\/a>/);
  assert.match(html, /<li class="task-list-item"><input checked="" disabled="" type="checkbox"> The PR has a Milestone\s*<\/li>/);
  assert.match(rich, /:deep\(\.md-doc :is\(p, ul, ol, dl, pre, table, blockquote, details\)\) \{ margin: 0 0 var\(--dev-space-4\); \}/);
  assert.match(rich, /:deep\(\.md-doc h3\) \{ font-size: var\(--dev-font-xl\); line-height: var\(--dev-font-xl-lh\); \}/);
  assert.match(rich, /:deep\(\.md-doc > :first-child\) \{ margin-top: 0; \}/);
});

test('references: #12, owner/repo#12, @login and @org/team are links, but not in code, in a link, or in an address', () => {
  const html = md('See #123 and rancher/fleet#45, cc @octocat and @rancher/ui-team. Mail a@example.com. `#99 @no` [#77](https://e.x)');

  assert.match(html, /<a href="https:\/\/github\.com\/rancher\/dashboard\/issues\/123" target="_blank" rel="noopener noreferrer">#123<\/a>/);
  assert.match(html, /<a href="https:\/\/github\.com\/rancher\/fleet\/issues\/45" [^>]+>rancher\/fleet#45<\/a>/);
  assert.match(html, /<a class="md-mention" href="https:\/\/github\.com\/octocat" [^>]+>@octocat<\/a>/);
  assert.match(html, /<a class="md-mention" href="https:\/\/github\.com\/orgs\/rancher\/teams\/ui-team" [^>]+>@rancher\/ui-team<\/a>/);
  assert.match(html, /<code>#99 @no<\/code>/);
  assert.match(html, />#77<\/a>/);
  assert.doesNotMatch(html, /github\.com\/example\b|issues\/77|issues\/99/);
  assert.doesNotMatch(renderMd('#123 @me'), /<a/, 'with no repository, nothing is linked');
  assert.doesNotMatch(md('<pre>\n#123 @me\n</pre>'), /<a/);
});

test('GitHub\'s own addresses are shown short, and relative links are read as a browser on GitHub reads them', () => {
  const html = md('https://github.com/rancher/dashboard/pull/19994 https://github.com/rancher/virtual-clusters-ui/issues/165 https://github.com/rancher/fleet/issues/7#issuecomment-123 [named](https://github.com/rancher/dashboard/pull/1)');

  assert.match(html, /href="https:\/\/github\.com\/rancher\/dashboard\/pull\/19994">#19994<\/a>/);
  assert.match(html, /href="https:\/\/github\.com\/rancher\/virtual-clusters-ui\/issues\/165">rancher\/virtual-clusters-ui#165<\/a>/);
  assert.match(html, />rancher\/fleet#7 \(comment\)<\/a>/);
  assert.match(html, />named<\/a>/, 'a link with words of its own keeps them');
  assert.match(githubRefs('<a target="_blank" rel="noopener" href="../blob/main/README.md">r</a>', 'o/r'), /href="https:\/\/github\.com\/o\/r\/blob\/main\/README\.md"/);
  assert.match(githubRefs('<img src="/o/r/raw/main/a.png">', 'o/r'), /src="https:\/\/github\.com\/o\/r\/raw\/main\/a\.png"/);
  assert.equal(githubRefs('<a target="_blank" rel="noopener" href="#top">top</a>', 'o/r'), '<a target="_blank" rel="noopener">top</a>', 'an anchor on GitHub\'s page has nowhere to go here');
  assert.match(rich, /:deep\(\.md-mention\) \{ font-weight: 600; \}/);
});
