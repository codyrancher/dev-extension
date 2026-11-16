// git's unified diff of a workspace's checkout, split into the files the pull request tab's diff components draw
// (components/pr/diff.ts, components/code/CodeView.vue). The Review tab (WorkspaceReview.vue) and the drawer's Live
// tab (LivePanel.vue, its Changes view) both read a checkout's changes and draw them, so they split them one way.
//
// Pure and import-free.

/**
 * One entry per file with its patch: `{ path, status, additions, deletions, patch, binary }`, sorted by path.
 *
 * @param {string} text git's output: `diff --git` sections, as `git diff` and `git diff --no-index` print them.
 * @returns {{ path: string, status: 'added' | 'removed' | 'modified' | 'renamed', additions: number, deletions: number, patch: string, binary: boolean }[]}
 */
export function parseWorkspaceDiff(text) {
  const out = [];
  const chunks = String(text || '').split(/^diff --git /m).slice(1);

  for (const chunk of chunks) {
    const lines = chunk.split('\n');
    const head = lines[0] || '';
    const m = /^"?a\/(.*?)"? "?b\/(.*?)"?$/.exec(head) || /^(\S+) (\S+)$/.exec(head);
    let path = (m?.[2] || m?.[1] || head).replace(/^"?b\//, '').replace(/"$/, '');

    if (path === '/dev/null') {
      path = (m?.[1] || '').replace(/^a\//, '');
    }
    const meta = lines.slice(1);
    const status = meta.some((l) => l.startsWith('new file mode') || l.startsWith('--- /dev/null')) ? 'added'
      : meta.some((l) => l.startsWith('deleted file mode') || l.startsWith('+++ /dev/null')) ? 'removed'
        : meta.some((l) => l.startsWith('rename from')) ? 'renamed' : 'modified';
    const at = meta.findIndex((l) => l.startsWith('@@'));
    const patch = at === -1 ? '' : meta.slice(at).join('\n').replace(/\n$/, '');
    const binary = meta.some((l) => /^Binary files/.test(l));
    const additions = (patch.match(/^\+(?!\+\+)/gm) || []).length;
    const deletions = (patch.match(/^-(?!--)/gm) || []).length;

    out.push({
      path: path.replace(/^\.\//, ''), status, additions, deletions, patch, binary,
    });
  }

  return out.sort((a, b) => a.path.localeCompare(b.path));
}
