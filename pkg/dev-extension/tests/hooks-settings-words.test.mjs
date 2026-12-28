// Two lines a person decides by: how open the list of tool images is, and whether a hook given back is on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { DEFAULT_TOOL_IMAGES, toolImagesOpenLine } from '../hooks/tool-yaml.mjs';
import { hookAdminInboxItems } from '../hooks/ui-state.mjs';

const tail = (registry) => ` can run as a tool. To allow one organization's images only, write it after the registry, like ${ registry }/your-org.`;

test('Settings says which entries of the image list let in anything anyone publishes', () => {
  assert.equal(toolImagesOpenLine(DEFAULT_TOOL_IMAGES.join('\n')), `Any image anyone publishes on quay.io, ghcr.io or docker.io/library${ tail('quay.io') }`);
  assert.equal(toolImagesOpenLine('quay.io/jupyter\nghcr.io/acme/tools\ndocker.io/bitnami'), '', 'a narrowed list says nothing');
  assert.equal(toolImagesOpenLine('  ghcr.io/  \r\nquay.io/jupyter'), `Any image anyone publishes on ghcr.io${ tail('ghcr.io') }`);
  assert.equal(toolImagesOpenLine('index.docker.io/library\nquay.io'), `Any image anyone publishes on index.docker.io/library or quay.io${ tail('index.docker.io') }`);
  assert.equal(toolImagesOpenLine(''), '');
  const sheet = fs.readFileSync(new URL('../components/settings/HooksSettingsSection.vue', import.meta.url), 'utf8');

  assert.match(sheet, /return toolImagesOpenLine\(this\.imagesText\);/, 'from what is in the box, so it follows an edit');
  assert.match(sheet, /v-if="imagesOpenLine"/);
});

test('a hold lifted from a hook that stays off does not say it is back on', () => {
  const said = (staysOff) => hookAdminInboxItems([{
    id: 'n1', action: 'enable-one', hookId: 'my-work', hookTitle: 'My Work', by: 'Dana Shah', reason: 'Fixed', ...(staysOff ? { staysOff } : {}),
  }])[0].title;

  for (const why of ['own', 'sigil']) {
    assert.equal(said(why), 'Dana Shah lifted the hold on your hook My Work: “Fixed” My Work stays off. Turn it on in Hooks when you want it.');
  }
  assert.equal(said(''), 'Dana Shah turned your hook My Work back on: “Fixed”.', 'an older dev-api, or a hook that is on');
});
