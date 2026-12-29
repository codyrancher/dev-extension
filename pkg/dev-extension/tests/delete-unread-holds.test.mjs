// The question before a delete says what only the workspace holds (workspace-holds.mjs). When that can't be read it says so
// and warns: never that nothing would be lost (V74). The dialog's own code, over workspace-tools.ts whole, whoever asks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stripTypeScriptTypes } from 'node:module';

import { compile, read } from './sfc-mount-rig.mjs';
import { adminHold } from '../admin-hold.mjs';
import { deleteQuestionWith, holdsOf, holdsScript } from '../workspace-holds.mjs';
import { nodeScript, nodeCommand } from '../workspace-provision.mjs';

const refusal = () => Promise.reject(Object.assign(new Error('pods is forbidden'), { status: 403 }));
const names = {
  // The dialog's own wait for an answer does not hold the test open.
  setTimeout: (fn, ms) => setTimeout(fn, ms).unref(),
  adminHold, nodeScript, nodeCommand, holdsOf, holdsScript, workspaceNamespace: (name) => `dev-${ name }`, WORKSPACE_CONTAINER: 'workspace', devFetch: refusal, clusterBase: () => '', UNREWRITE_B64: '', DEV_SERVER_PROCESS: 'x', treeVolumes: [], workspaceRoot: (name) => `/workspaces/${ name }`,
};

/** workspace-tools.ts, its pod found by `workspacePod` and its commands run by `podExecDetail`. */
function tools({ workspacePod, ...over }) {
  const source = stripTypeScriptTypes(read('workspace-tools.ts')).replace(/^import[\s\S]*?from '[^']+';$/gm, '').replace(/^export /gm, '');
  const given = { ...names, ...over, workspaceCommandPod: async(name) => ({ pod: await workspacePod(name), own: true }) };

  // eslint-disable-next-line no-new-func
  return new Function(...Object.keys(given), `${ source }\nreturn { workspaceHolds };`)(...Object.values(given));
}

/** The question asked when `lte-pr-9` is deleted in a world where its pod answers as `over` says. */
async function question(over) {
  const asker = 'components/home/DeleteWorkspace.vue';
  const { methods } = compile(asker, {
    UiDialog: {}, ask: {}, deleteQuestionWith, deleteWorkspace: async() => {}, devApiSaid: () => false, workspaceTools: tools(over),
  }, read(asker).replace("await import('../../workspace-tools')", 'workspaceTools'));
  let asked = null;

  await methods.remove.call({
    askQuestion: async(q) => {
      asked = q;

      return false;
    },
  }, 'lte-pr-9', 'Sort the list', { repo: 'acme/app', pr: 9 });

  return asked;
}

const pod = async() => 'dev-lte-pr-9-0';
const says = (out, status = '') => async() => ({ out, status });
const UNREAD = {
  'Rancher refuses its pods':               { workspacePod: refusal, podExecDetail: refusal },
  'Rancher refuses a command in its pod':   { workspacePod: pod, podExecDetail: says('', 'the connection to the pod failed') },
  'it is paused, so it has no pod':         { workspacePod: async() => null, podExecDetail: refusal },
  'its pod went away':                      { workspacePod: pod, podExecDetail: () => Promise.reject(new Error('the pod is gone')) },
  'the command answers nothing':            { workspacePod: pod, podExecDetail: says('') },
  'the command is cut off before its end':  { workspacePod: pod, podExecDetail: says('@@CHANGED 0\n@@STASHED 0\n') },
};

for (const [who, admin] of [['the owner or a collaborator', false], ['an administrator', true]]) {
  for (const [why, over] of Object.entries(UNREAD)) {
    test(`${ who }: ${ why }`, async() => {
      adminHold.admin = admin;
      const { message, danger } = await question(over);

      assert.match(message, /^It could not be checked for work that is not on GitHub, which would be lost\./);
      assert.doesNotMatch(message, /All its work is on GitHub/);
      assert.equal(danger, true);
    });
  }

  test(`${ who }: what was read is said, and "all of it" only when the reading finished`, async() => {
    adminHold.admin = admin;
    const read = (out) => question({ workspacePod: pod, podExecDetail: says(out) });

    assert.match((await read('@@CHANGED 0\n@@STASHED 0\n@@DONE\n')).message, /^All its work is on GitHub\./);
    const lost = await read('@@CHANGED 2\n@@STASHED 0\n@@AHEAD 1 sort\n@@DONE\n');

    assert.match(lost.message, /^Deleting it loses work that is not on GitHub: 1 commit on sort and 2 uncommitted files\./);
    assert.equal(lost.confirmLabel, 'Delete anyway');
  });
}
