// Whether the workspace page can be drawn inside a modal yet (nextup-workspace-modal.md §1.1): WorkspaceDetail takes
// `name`, `link` and `embedded` instead of the route. Until it does, a press that would open the workspace modal goes
// to the workspace's page with the same link, which lands on the same item, rather than open a modal with no workspace.
// Asked on the press, so the page's code is loaded only when a workspace is opened.
type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

let embeddable: Promise<boolean> | null = null;

/** Whether `WorkspaceDetail` declares the props an embedded workspace needs. */
export function workspaceEmbeds(): Promise<boolean> {
  if (!embeddable) {
    embeddable = import('../pages/WorkspaceDetail.vue')
      .then((mod: Json) => {
        const props = mod?.default?.props || {};

        return !!props.name && !!props.link && !!props.embedded;
      })
      .catch(() => false);
  }

  return embeddable;
}
