// The Jira ticket's dialog (JiraTriage.vue), mounted. The files going on the ticket, the workspace's recordings and the
// upload in progress were never declared, so the dialog threw as soon as the ticket had been read: it stayed on
// "Reading…" and its footer never offered Apply.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  Vue, compile, flush, mount, stub,
} from './sfc-mount-rig.mjs';
import { TRIAGE_MOVES, answeredBy } from '../jira-steps.mjs';

const UI = [
  'Box', 'Grid', 'Row', 'Section', 'Stack', 'UiBadge', 'UiBanner', 'UiButton', 'UiField', 'UiInput', 'UiLink', 'UiSpinner', 'UiText', 'UiTextarea',
];
const PROPOSAL = {
  current: { status: 'New', assignee: '', team: '', affectsVersions: [] }, transitions: [], recommendation: null,
};

async function dialog({ proposal = PROPOSAL, files = [], apply = async() => ({}) } = {}) {
  const said = [];
  const component = compile('components/JiraTriage.vue', {
    ...Object.fromEntries(UI.map((name) => [name, stub(name, { slots: ['badges', 'actions'] })])),
    AsyncButton: stub('AsyncButton'), LabeledSelect: stub('LabeledSelect'), Facts: stub('Facts'), CommentAttachments: stub('CommentAttachments'),
    ArtifactThumb: stub('ArtifactThumb'), CommentDiscussion: stub('CommentDiscussion'), DiscussButton: stub('DiscussButton'),
    jiraOptions: async() => ({
      teams: [], assignees: [], resolutions: [], fixVersions: [], affectsVersions: [], defaults: {},
    }), jiraProposal: async() => proposal, jiraApply: apply, dismissJiraRecommendation: async() => {},
    amendJiraRecommendation: async() => {}, jiraEmbed: (name) => `!${ name }!`, jiraBase: () => 'https://jira.example',
    devFetch: async() => ({ files }), workspaceMediaListUrl: () => '', workspaceMediaFileUrl: () => '', artifactKind: () => 'image/png',
    putArtifact: async(workspace, name) => `artifacts/review/${ name }`, TRIAGE_MOVES, answeredBy,
  });
  let page;
  const view = mount(() => Vue.h(component, {
    bug: 'SURE-1', workspace: 'w', ref: (el) => (page = el || page), onState: (state) => said.push(state),
  }));

  await flush(12);

  return { page, said, text: () => view.host.textContent };
}

test('the dialog draws the ticket once it is read, and tells the footer it is ready with nothing to apply yet', async() => {
  const { said, text } = await dialog();

  assert.match(text(), /SURE-1[\s\S]*New/);
  assert.doesNotMatch(text(), /Reading SURE-1/);
  assert.deepEqual(said.at(-1), { ready: true, hasChange: false, attachments: 0 });
});

test('a file from this machine goes on the ticket with Apply: listed, named in the comment, and the list empties after', async() => {
  const sent = [];
  const { page, said } = await dialog({ apply: async(bug, change) => sent.push(change) && {} });

  await page.stageUpload({ target: { files: [{ name: 'shot.png', arrayBuffer: async() => new ArrayBuffer(3) }], value: 'x' } });
  await flush();
  assert.deepEqual(said.at(-1), { ready: true, hasChange: true, attachments: 1 });
  assert.equal(page.busy, '');
  await page.apply(() => {});
  await flush();
  assert.deepEqual([sent[0].attachments, sent[0].comment], [['review/shot.png'], '!shot.png!']);
  assert.deepEqual(said.at(-1), { ready: true, hasChange: false, attachments: 0 });
});

test('the workspace\'s own recordings are offered once read, without the ones already going; the agent\'s files alone are no change', async() => {
  const { page, said } = await dialog({
    proposal: { ...PROPOSAL, recommendation: { reason: '', attachments: [{ path: 'artifacts/a.png', name: 'a.png' }] } },
    files:    [{ path: 'a.png', type: 'image/png' }, { path: 'b.png', type: 'image/png' }],
  });

  assert.deepEqual(page.unstaged.map((f) => f.path), ['b.png']);
  assert.deepEqual(said.at(-1), { ready: true, hasChange: true, attachments: 1 });
});
