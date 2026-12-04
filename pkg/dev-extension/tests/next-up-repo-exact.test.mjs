// `repo:` on the Workbench matches a card's own repository alone, the one its label shows, as GitHub's `repo:` does
// (the person, 2026-12-04): repo:harvester/harvester also let in the harvester-ui-extension and docs cards, through the
// harvester/harvester issues they are linked to. The N of M line and the Repo picker count the same cards.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseView, viewFacts, viewKeeps, withViewChoice,
} from '../workbench-views.mjs';
import { nextUpRepoOf, nextUpFilterCounts, nextUpRepoGroups } from '../next-up-filter.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// Cards as next-up.mjs makes them: each of its own repository; the ui-extension's and the docs' pull requests are linked
// to harvester/harvester issues (#12118 and #10567), and an agent's card names a harvester workspace, not a repository.
const ITEMS = [
  { key: 'bug', repo: 'harvester/harvester', title: '[BUG] Virtual Machine Scheduling tab does not populate' },
  { key: 'bgp', repo: 'harvester/harvester', title: '[ENHANCEMENT] UI Improve bgp speaker' },
  { key: 'ui', repo: 'harvester/harvester-ui-extension', title: 'fix: add the guest agent back after the user data is cleared', linked: 'harvester/harvester#12118' },
  { key: 'docs', repo: 'harvester/docs', title: 'docs: describe the VNC console toolbar', linked: 'harvester/harvester#10567' },
  { key: 'dash', repo: 'rancher/dashboard', title: 'Fleet: refine the dashboard' },
  { key: 'agent', workspace: 'lte-vnc', origin: 'agent', title: 'An agent in a harvester workspace' },
  { key: 'jira', origin: 'jira', title: 'SURE-1 A Jira bug' },
];
const WORKSPACES = { workspaceRepos: { 'lte-vnc': 'harvester/harvester' } };

/** The widget's filter context (NextUpWidget contextFor): a card's facts with its own repository, as viewFactsFor reads it. */
function contextFor(filter) {
  const parsed = parseView(filter);

  return parsed.terms.length ? {
    ...WORKSPACES,
    viewKeeps: (item) => viewKeeps(parsed, viewFacts({ title: item.title, repo: nextUpRepoOf(item, WORKSPACES) })),
  } : WORKSPACES;
}

const kept = (filter) => ITEMS.filter((i) => contextFor(filter).viewKeeps(i)).map((i) => i.key);

test('repo:harvester/harvester keeps that repository\'s own cards, and no other repository\'s linked to its issues', () => {
  assert.deepEqual(kept('repo:harvester/harvester'), ['bug', 'bgp', 'agent']);
  assert.deepEqual(kept('repo:Harvester/Harvester'), ['bug', 'bgp', 'agent'], 'case does not matter, as on GitHub');
  assert.deepEqual(kept('repo:harvester/docs'), ['docs']);
});

test('repo:harvester/* keeps every harvester repository\'s cards', () => {
  assert.deepEqual(kept('repo:harvester/*'), ['bug', 'bgp', 'ui', 'docs', 'agent']);
  assert.deepEqual(kept('repo:rancher/*'), ['dash']);
});

test('a list of repositories, -repo:, and a card with no repository', () => {
  assert.deepEqual(kept('repo:harvester/docs,rancher/dashboard'), ['docs', 'dash']);
  assert.deepEqual(kept('-repo:harvester/harvester'), ['ui', 'docs', 'dash', 'jira'], 'a Jira bug has no repository to be left out by');
  assert.deepEqual(kept('repo:harvester/harvester title:*Scheduling*'), ['bug']);
  assert.deepEqual(kept('repo:*'), ['bug', 'bgp', 'ui', 'docs', 'dash', 'agent'], 'any repository is still one: not the Jira bug');
});

test('the N of M line and the Repo picker count the same cards, for a repository and for a whole owner', () => {
  for (const filter of ['repo:harvester/harvester', 'repo:harvester/docs', 'repo:harvester/*', 'repo:harvester/harvester title:*Scheduling*']) {
    const chosen = /repo:(\S+)/.exec(filter)[1];
    const line = nextUpFilterCounts(ITEMS, contextFor(filter)).all;
    // The picker counts within the filter less its repo: terms (NextUpWidget repoPickerContext).
    const groups = nextUpRepoGroups(ITEMS, contextFor(withViewChoice(filter, 'repo', [])), { filter: 'all', repo: chosen });
    const owner = groups.owners.find((o) => o.owner === chosen.split('/')[0]);
    const picker = chosen.endsWith('/*') ? owner.count : owner.repos.find((r) => r.id === chosen).count;

    assert.equal(line, picker, `${ filter }: the line says ${ line }, the picker ${ picker }`);
  }
  assert.equal(nextUpFilterCounts(ITEMS, contextFor('repo:harvester/harvester')).all, 3);
});

test('a card linked to a harvester/harvester issue is not kept by repo:harvester/harvester through that issue', () => {
  const view = parseView('repo:harvester/harvester');
  const linkedRepo = (item) => String(item.linked || '').split('#')[0];
  // What the widget handed over before (the old path): the label's repository, and beside it the card's own, its
  // linked issue's and its pull request's, any of which let a card in.
  const handed = (item) => viewFacts({
    title: item.title, repo: nextUpRepoOf(item, WORKSPACES), repos: [item.repo, linkedRepo(item), nextUpRepoOf(item, WORKSPACES)],
  });
  const linked = ITEMS.filter((item) => item.linked);

  assert.deepEqual(linked.map((item) => [item.key, linkedRepo(item)]), [['ui', 'harvester/harvester'], ['docs', 'harvester/harvester']]);
  for (const item of linked) {
    assert.equal(viewKeeps(view, handed(item)), false, `${ item.key } (${ item.repo }) is kept through its linked issue`);
    assert.equal(viewKeeps(parseView(`repo:${ item.repo }`), handed(item)), true, `${ item.key } is kept by its own repository`);
  }
  assert.equal(viewFacts({ repo: ' Harvester/Harvester ' }).repo, 'harvester/harvester');
});

test('NextUpWidget reads a card\'s repository as its label shows it, not through its issue or pull request', () => {
  const widget = fs.readFileSync(path.join(PKG, 'components/home/widgets/NextUpWidget.vue'), 'utf8');
  const facts = widget.slice(widget.indexOf('    viewFactsFor(item) {'), widget.indexOf('    contextFor(parsed) {'));

  assert.match(facts, /cache\.set\(item\.key, viewFacts\(\{\n\s+title:\s+this\.cardTitle\(item\),\n(\s+\/\/[^\n]*\n)*\s+repo:\s+nextUpRepoOf\(item, this\.filterContext\),\n/);
  assert.doesNotMatch(facts, /repos:|issue\?\.repo|pr\?\.repo/);
  // The label is the same reading of it.
  assert.match(widget, /repo:\s+repoBadge\(nextUpRepoOf\(item, this\.filterContext\)\),/);
});
