// One reader for the list form of a nav hook: what dev-api saves and what the tab runs are the same file, so a list
// the tab would refuse is refused on save, and one that saves is drawn.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { applyNavList, createNavYamlTransform, parseNavYaml } from '../hooks/nav-yaml.mjs';

const said = (yaml) => parseNavYaml(yaml).errors.map((e) => [e.line, e.message]);

test('a list is read whole: comments, quotes, numbers and an empty section', () => {
  const read = parseNavYaml([
    'kind: nav # the list form', 'apiVersion: 1', 'bar:', '  - id: notes', '    label: "Note # book"', '    order: 2', '  -', '    id: docs', '    to: https://docs.example.com/a', 'menu: []',
  ].join('\n'));

  assert.deepEqual(read, {
    ok: true, format: 'list', kind: 'nav', apiVersion: 1, bar: [{ id: 'notes', label: 'Note # book', order: 2 }, { id: 'docs', to: 'https://docs.example.com/a' }], menu: [], errors: [],
  });
  assert.equal(parseNavYaml('bar:\n  - id: notes\n').menu, null, 'a section it does not name is left as Workbench draws it');
});

test('each mistake is said once, with its line', () => {
  assert.deepEqual(said('kind: page\napiVersion: 2\nbar: notes\nshelf:\n  - id: a\nnonsense'), [
    [1, 'Line 1: nav YAML "kind" must be "nav", got "page".'],
    [2, 'Line 2: unsupported apiVersion "2"; expected 1.'],
    [3, 'Line 3: "bar" must be a YAML list of entries.'],
    [4, 'Line 4: unknown top-level key "shelf" in nav YAML.'],
    [5, 'Line 5: unexpected indented line outside "bar" or "menu".'],
    [6, 'Line 6: expected a top-level YAML key (kind, apiVersion, bar, or menu).'],
  ]);
  assert.deepEqual(said('bar:\n    id: early\n  - id: Bad Id\n  - id: a\n    to: ../up\n    icon: x\n    words\n  - id: a\n    label: 5'), [
    [2, 'Line 2: expected a list item starting with "-" under "bar".'],
    [6, 'Line 6: unknown entry field "icon" in bar.'],
    [7, 'Line 7: expected "key: value" in a bar entry.'],
    [3, 'Line 3: bar entry requires a valid "id".'],
    [4, 'Line 4: "to" in bar must be a valid Workbench path or https:// URL.'],
    [8, 'Line 8: duplicate id "a" in bar.'],
    [8, 'Line 8: "label" in bar must be a non-empty string.'],
  ]);
  assert.deepEqual(said('kind: nav'), [[1, 'Nav YAML list must define a "bar" or "menu" section.']]);
});

test('a value that is not true, false or a number is refused, where the tab used to take it for shown', () => {
  assert.deepEqual(said('menu:\n  - id: tour\n    visible: no\n  - id: home\n    order: first\n  - divider: yes'), [
    [2, 'Line 2: "visible" in menu must be true or false.'],
    [4, 'Line 4: "order" in menu must be a number.'],
    [6, 'Line 6: menu entry requires a valid "id".'],
    [6, 'Line 6: "divider" in menu must be true or false.'],
  ]);
  assert.deepEqual(said('menu:\n  - id: live\n    hidden: true'), [[2, 'Line 2: kept menu entry "live" cannot be hidden.']]);
  assert.throws(() => createNavYamlTransform('menu:\n  - id: tour\n    visible: no'), (e) => e.line === 2 && /must be true or false/.test(e.message));
});

test('a list saved for a later minor version of the hook API still draws', () => {
  assert.equal(parseNavYaml('apiVersion: 1.2\nbar:\n  - id: notes').ok, true, 'dev-api saves it');
});

test('a divider with an id of its own is drawn', () => {
  const { menu } = parseNavYaml('menu:\n  - id: tour\n  - id: rule\n    divider: true\n  - id: home');
  const drawn = applyNavList([{ id: 'home', label: 'Home' }, { id: 'tour', label: 'Tour' }], menu);

  assert.deepEqual(drawn.map((e) => [e.id, !!e.divider]), [['tour', false], ['rule', true], ['home', false]]);
});
