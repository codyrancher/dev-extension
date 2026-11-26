// The changed files of a diff as a tree, the way a project folds, rather than a column of paths.
//
// The pull request tab built this inline, and the review of a workspace's branch needs the same
// tree: a directory that holds nothing but one other directory is drawn as one row
// (`shell/components/nav`), so a change three folders deep is not three rows of chevrons before
// the first file. Built here for both (components/code/FileTree.vue draws it).
//
// Pure and import-free, so node tests load it as it is (tests/file-tree.test.mjs).

/**
 * One row per directory and file, in the order they are drawn, with what each row needs to be drawn.
 *
 * Directories come before the files beside them, each level in the order the files were given
 * (sorted by path, that is alphabetical). A directory in `collapsed` keeps its row and drops
 * everything under it.
 *
 * @template {{ path: string }} F
 * @param {F[]} files
 * @param {Set<string>} [collapsed] Directory paths that are folded.
 * @returns {{ kind: 'dir' | 'file', key: string, name: string, depth: number, path: string, parent: string, file?: F, expanded?: boolean }[]}
 */
export function fileTreeRows(files, collapsed = new Set()) {
  const root = { children: new Map(), files: [] };

  for (const file of files || []) {
    const parts = String(file.path || '').split('/');
    let node = root;

    for (const dir of parts.slice(0, -1)) {
      let next = node.children.get(dir);

      if (!next) {
        next = { children: new Map(), files: [] };
        node.children.set(dir, next);
      }
      node = next;
    }
    node.files.push(file);
  }

  const rows = [];
  const walk = (node, prefix, depth) => {
    for (const [name, child] of node.children) {
      let label = name;
      let path = prefix ? `${ prefix }/${ name }` : name;
      let cur = child;

      // A directory with only one directory in it is one row: `shell/components/nav`.
      while (!cur.files.length && cur.children.size === 1) {
        const [onlyName, only] = [...cur.children][0];

        label += `/${ onlyName }`;
        path += `/${ onlyName }`;
        cur = only;
      }
      const open = !collapsed.has(path);

      rows.push({
        kind: 'dir', key: `dir:${ path }`, name: label, depth, path, parent: prefix, expanded: open,
      });
      if (open) {
        walk(cur, path, depth + 1);
      }
    }
    for (const file of node.files) {
      rows.push({
        kind:   'file',
        key:    file.path,
        name:   file.path.split('/').pop() || file.path,
        depth,
        path:   file.path,
        parent: prefix,
        file,
      });
    }
  };

  walk(root, '', 0);

  return rows;
}

/**
 * The files whose path has every word of `query` in it, in any order and any case.
 *
 * Words rather than one substring, because a person filtering a tree types the parts they
 * remember: `nav group` finds `shell/components/nav/Group.vue`.
 *
 * @template {{ path: string }} F
 * @param {F[]} files
 * @param {string} query
 * @returns {F[]}
 */
export function filterFiles(files, query) {
  const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);

  if (!words.length) {
    return files || [];
  }

  return (files || []).filter((file) => {
    const path = String(file.path || '').toLowerCase();

    return words.every((word) => path.includes(word));
  });
}

/**
 * Which row a tree key moves to, for the keyboard: the WAI-ARIA tree pattern, on the rows above.
 *
 * Answers `{ focus }` (an index to move to), `{ toggle }` (a directory's path to fold or unfold),
 * `{ open }` (an index to activate) or null for a key the tree does not take.
 *
 * @param {{ kind: string, depth: number, path: string, expanded?: boolean }[]} rows
 * @param {number} at The index that has focus.
 * @param {string} key KeyboardEvent.key
 * @returns {{ focus?: number, toggle?: string, open?: number } | null}
 */
export function treeKey(rows, at, key) {
  const row = rows[at];

  if (!row) {
    return rows.length ? { focus: 0 } : null;
  }
  switch (key) {
  case 'ArrowDown':
    return { focus: Math.min(rows.length - 1, at + 1) };
  case 'ArrowUp':
    return { focus: Math.max(0, at - 1) };
  case 'Home':
    return { focus: 0 };
  case 'End':
    return { focus: rows.length - 1 };
  case 'ArrowRight':
    if (row.kind === 'dir') {
      return row.expanded ? { focus: Math.min(rows.length - 1, at + 1) } : { toggle: row.path };
    }

    return null;
  case 'ArrowLeft': {
    if (row.kind === 'dir' && row.expanded) {
      return { toggle: row.path };
    }
    // To the directory this row is in.
    for (let i = at - 1; i >= 0; i--) {
      if (rows[i].kind === 'dir' && rows[i].depth < row.depth) {
        return { focus: i };
      }
    }

    return null;
  }
  case 'Enter':
  case ' ':
    return row.kind === 'dir' ? { toggle: row.path } : { open: at };
  default:
    return null;
  }
}
