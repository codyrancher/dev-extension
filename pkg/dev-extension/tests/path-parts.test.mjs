// How a path gives way where there is no room for it (ui/code/path-parts.mjs, drawn by UiPath).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  pathParts, pathWords, nameWords, fitPath, EXT_MAX,
} from '../ui/code/path-parts.mjs';

const name = (path) => {
  const { head, tail, ext } = pathParts(path, { nameOnly: true });

  return [head, tail, ext];
};

test('a Rancher model\'s name keeps only its real extension, and its middle gives way', () => {
  assert.deepEqual(name('management.cattle.io.globalrole.test.ts'), ['management.cattle.io.', 'globalrole', '.test.ts']);
  assert.deepEqual(name('management.cattle.io.globalrole.po.ts'), ['management.cattle.io.', 'globalrole', '.po.ts']);
  assert.deepEqual(name('provisioning.cattle.io.cluster.js'), ['provisioning.cattle.io.', 'cluster', '.js']);
});

test('the known compound extensions, a compressed file and a plain one', () => {
  assert.equal(name('product-side-nav-highlighting.spec.ts')[2], '.spec.ts');
  assert.deepEqual(name('product-side-nav-highlighting.spec.ts').slice(0, 2), ['product-side-nav-', 'highlighting']);
  assert.equal(name('shell.d.ts')[2], '.d.ts');
  assert.equal(name('Button.stories.ts')[2], '.stories.ts');
  assert.equal(name('admin-charts.json.br')[2], '.json.br');
  assert.equal(name('Group.vue')[2], '.vue');
  assert.equal(name('archive.tar.gz')[2], '.tar.gz');
  assert.equal(name('settings.list.ts')[2], '.ts', 'a word that is not a known compound stays with the name');
});

test('names with no extension to keep, and short names that are not cut', () => {
  assert.deepEqual(name('README'), ['README', '', '']);
  assert.deepEqual(name('.gitignore'), ['.gitignore', '', '']);
  assert.deepEqual(name('Group.vue'), ['Group', '', '.vue']);
  assert.equal(name(`x.${ 'y'.repeat(EXT_MAX + 1) }`)[2], '', 'a suffix too long to be an extension is part of the name');
});

test('a path keeps its directory apart, unless only the name is wanted', () => {
  assert.deepEqual(pathParts('shell/models/management.cattle.io.globalrole.js'), {
    dir: 'shell/models/', head: 'management.cattle.io.', tail: 'globalrole', ext: '.js',
  });
  assert.equal(pathParts('shell/models/x.js', { nameOnly: true }).dir, '');
  assert.equal(pathParts('x.js').dir, '');
});

test('a name is split into the words it is read as: separators and camelCase humps', () => {
  assert.deepEqual(nameWords('RoleDetailEdit'), ['Role', 'Detail', 'Edit']);
  assert.deepEqual(nameWords('management.cattle.io.roletemplate'), ['management.', 'cattle.', 'io.', 'roletemplate']);
  assert.deepEqual(nameWords('product-side-nav_highlighting'), ['product-', 'side-', 'nav_', 'highlighting']);
  assert.deepEqual(nameWords('.gitignore'), ['.gitignore'], 'a leading dot stays with its word');
  assert.deepEqual(nameWords('XMLParser2Go'), ['XMLParser2', 'Go']);
  assert.deepEqual(pathWords('shell/components/nav/Group.vue'), {
    dir: ['shell/', 'components/', 'nav/'], head: [], tail: 'Group', ext: '.vue', line: '',
  });
  assert.deepEqual(pathWords('shell/x/RoleDetailEdit.test.ts', { nameOnly: true }), {
    dir: [], head: ['Role', 'Detail'], tail: 'Edit', ext: '.test.ts', line: '',
  });
});

test('a place\'s line is split off before the name is read, so a long line number never spoils its extension', () => {
  assert.deepEqual(pathWords('shell/x/uiplugin.test.ts:169'), {
    dir: ['shell/', 'x/'], head: [], tail: 'uiplugin', ext: '.test.ts', line: ':169',
  });
  assert.deepEqual(pathWords('a/management.cattle.io.cluster.po.ts:1690'), {
    dir: ['a/'], head: ['management.', 'cattle.', 'io.'], tail: 'cluster', ext: '.po.ts', line: ':1690',
  }, 'not `.ts:1690`, with `po.` in the name');
  assert.equal(pathWords('a/b.vue:12-20').line, ':12-20', 'a range');
  assert.equal(pathWords('Makefile:3').line, ':3');
  assert.equal(pathWords('Makefile:3').tail, 'Makefile');
  assert.equal(pathWords('a/b.vue').line, '');
  assert.equal(pathWords('a/c:d.vue').line, '', 'a colon in a name is not a line');
  assert.equal(pathWords('a/x:1y.vue').line, '', 'nor digits after one, short of the end');
});

test('it gives way a whole word at a time from the front, the directory first, keeping the last word and the extension', () => {
  const chars = (text) => text.length;
  const fit = (path, room, options) => fitPath(pathWords(path, options), room, chars);

  assert.deepEqual(fit('RoleDetailEdit.test.ts', 22, { nameOnly: true }), { text: 'RoleDetailEdit.test.ts', cut: false, over: false });
  assert.equal(fit('RoleDetailEdit.test.ts', 20, { nameOnly: true }).text, '…DetailEdit.test.ts', 'never "Rol…ailEdit"');
  assert.equal(fit('RoleDetailEdit.test.ts', 14, { nameOnly: true }).text, '…Edit.test.ts');
  assert.equal(fit('management.cattle.io.roletemplate.js', 20, { nameOnly: true }).text, '…io.roletemplate.js', 'never "m..roletem… .js"');
  assert.equal(fit('management.cattle.io.roletemplate.test.ts', 25, { nameOnly: true }).text, '…io.roletemplate.test.ts');
  assert.equal(fit('shell/components/nav/Group.vue', 15).text, '…nav/Group.vue', 'the directory goes first');
  assert.equal(fit('shell/components/nav/RoleDetailEdit.vue', 18).text, '…DetailEdit.vue', 'then the name\'s leading words');
  // Less room than the last word and the extension: they are cut from the front too, a character at a time.
  assert.deepEqual(fit('RoleDetailEdit.test.ts', 8, { nameOnly: true }), { text: '…test.ts', cut: true, over: true });
  assert.deepEqual(fit('RoleDetailEdit.test.ts', 12, { nameOnly: true }), { text: '…dit.test.ts', cut: true, over: true }, 'a character at a time, the first first');
  assert.deepEqual(fit('RoleDetailEdit.test.ts', 11, { nameOnly: true }), { text: '…it.test.ts', cut: true, over: true });
  assert.deepEqual(fit('Edit.test.ts', 9, { nameOnly: true }), { text: '….test.ts', cut: true, over: true }, 'nothing before the last word: the ellipsis is the cut');
});

test('a place\'s line number is kept last of all: words go, then the last word and the extension from the front, never the line', () => {
  const chars = (text) => text.length;
  const fit = (path, room) => fitPath(pathWords(path), room, chars);

  assert.equal(fit('shell/x/uiplugin.test.ts:169', 28).text, 'shell/x/uiplugin.test.ts:169');
  assert.equal(fit('shell/x/uiplugin.test.ts:169', 25).text, '…x/uiplugin.test.ts:169');
  assert.equal(fit('shell/x/uiplugin.test.ts:169', 21).text, '…uiplugin.test.ts:169');
  assert.deepEqual(fit('shell/x/uiplugin.test.ts:169', 12), { text: '…test.ts:169', cut: true, over: true }, 'at least "…test.ts:169" (the design review, round 2)');
  assert.equal(fit('shell/x/uiplugin.test.ts:169', 6).text, '…s:169');
  assert.equal(fit('shell/x/uiplugin.test.ts:169', 2).text, '…:169', 'past every character of the name: the line, for the drawing to clip');
  assert.equal(fit('a/management.cattle.io.cluster.po.ts:36', 20).text, '…io.cluster.po.ts:36');
  assert.equal(fit('a/management.cattle.io.cluster.po.ts:36', 17).text, '…cluster.po.ts:36');
});

test('the drawing measures the words it fits, carries the whole path as its title and its accessible text, and cuts only what is over', () => {
  const vue = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../ui/code/UiPath.vue'), 'utf8');

  assert.match(vue, /return fitPath\(this\.words, this\.room - this\.short, \(text\) => widthOf\(text, this\.font\)\);/);
  // In the font it is drawn in, weight included, from its parts: the computed shorthand can be empty.
  assert.match(vue, /return \[style\.fontStyle, style\.fontWeight, style\.fontSize, style\.fontFamily\]\.filter\(Boolean\)\.join\(' '\);/);
  assert.match(vue, /this\.font = fontOf\(el\);/);
  // Again when its container's room changes, once the fonts are in, and in less room when what is drawn is over after all.
  assert.match(vue, /this\.observer\.observe\(this\.\$el\.parentElement\);/);
  assert.match(vue, /document\.fonts\?\.ready\?\.then\(\(\) => this\.measure\(\)\);/);
  assert.match(vue, /this\.short = 0;\n\s+this\.\$nextTick\(\(\) => this\.check\(3\)\);/);
  assert.match(vue, /const over = shown\.scrollWidth - shown\.clientWidth;\n\n\s+if \(over > 0\) \{\n\s+this\.short \+= over \+ 1;/);
  assert.match(vue, /return `\$\{ dir\.join\(''\) \}\$\{ head\.join\(''\) \}\$\{ tail \}\$\{ ext \}\$\{ line \}`;/, 'its width the whole place\'s, line included');
  // The end is never cut with an ellipsis: that is what took a line number.
  assert.doesNotMatch(vue, /text-overflow/);
  assert.match(vue, /v-clean-tooltip="path \|\| undefined"/, 'the whole path in Workbench\'s own tooltip, not the browser\'s');
  assert.match(vue, /<span class="ui-path__whole">\{\{ path \}\}<\/span>/, 'the whole path for a screen reader');
  assert.match(vue, /class="ui-path__shown"\n\s+aria-hidden="true"/, 'and what is drawn hidden from it');
  assert.match(vue, /width: `\$\{ Math\.ceil\(widthOf\(this\.whole, this\.font\)\) \+ 1 \}px`/, 'sized by the whole path, so a cut never changes the room it was measured in');
});
