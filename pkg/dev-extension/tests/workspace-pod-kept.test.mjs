// The pod every workspace runs in, as 0.3.1075 rendered it. Another template or image makes each running workspace's
// pod again once a release is installed, so neither changes by accident. To change one on purpose, put the new values
// here once the dev-api that runs before that release paces the restarts (dev-api/tree-links.mjs, since 0.3.1077): the
// page writes the template while the older dev-api may still run, and one from before that restarts all idle ones at once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import { renderPodTemplate } from '../dev-api/render-bundles.mjs';
import { workspaceImageHash } from '../workspace-image.mjs';
import { appsFromSource, RELEASED } from './multiuser-p1-templates.mjs';

test('this build renders the workspace pods of 0.3.1075, in the same image, so installing it restarts none', async() => {
  const APPS = appsFromSource();
  // What the roll gate compares, for the two Apps a workspace is made from.
  const pod = (name) => createHash('sha256').update(renderPodTemplate(APPS[name](RELEASED).spec.templates).text).digest('hex').slice(0, 12);

  assert.deepEqual({ lte: pod('lteWorkspaceApp'), allInOne: pod('rancherWorkspaceApp'), image: (await workspaceImageHash()).slice(0, 12) }, {
    lte: '5313b50f9a3a', allInOne: '3e2fc4e72fad', image: '35b2c5b20a2b',
  });
});
