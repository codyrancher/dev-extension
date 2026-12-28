// The widget registry's page half: each type's component, loaded only when one is drawn and open, the
// sources it reads, and its count for the frame's badge (also shown when it is collapsed). What a type
// is called, what it can be configured with and what it starts as are home-layout.mjs's WIDGET_TYPES,
// which node tests read; tests/home-widgets.test.mjs holds the two halves to the same list of types.
import { defineAsyncComponent } from 'vue';
import WidgetSkeleton from '../components/home/WidgetSkeleton.vue';
import WidgetUnread from '../components/home/WidgetUnread.vue';
import { prRows, issueRows, alertRows } from '../row-actions.mjs';
import {
  home, homeRepo, dependabotOf, readDependabot, readJira, queueDrawn,
} from './home-data';

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface WidgetEntry {
  component: unknown;
  /** home-data.ts sources the widget reads whether it is open or not. */
  sources: string[];
  /** The badge: a number, or null while there is nothing to count yet. */
  count(widget: Json): number | null;
  /** The one read a collapsed widget makes, so its badge says something without its body. */
  prime?(widget: Json): void;
}

/**
 * A widget's code, loaded when one is drawn: until it is, the frame draws the widget's own skeleton (WidgetSkeleton,
 * handed the widget), at once, so a frame is never an empty box that grows when its code lands. Code that cannot be read
 * is said there (WidgetUnread).
 */
const lazy = (load: () => Promise<Json>) => defineAsyncComponent({
  loader: load, loadingComponent: WidgetSkeleton, errorComponent: WidgetUnread, delay: 0,
});

export const WIDGETS: Record<string, WidgetEntry> = {
  setup: {
    component: lazy(() => import(/* webpackChunkName: "my-work-setup" */ '../components/home/widgets/SetupWidget.vue')),
    sources:   ['setup', 'queue', 'workspaces'],
    count:     () => null,
  },
  'pr-list': {
    component: lazy(() => import(/* webpackChunkName: "my-work-lists" */ '../components/home/widgets/PrListWidget.vue')),
    sources:   ['queue', 'workspaces'],
    count:     (widget) => (queueDrawn() ? prRows(home.queue.work, widget.config).length : null),
  },
  'next-up': {
    component: lazy(() => import(/* webpackChunkName: "my-work-next" */ '../components/home/widgets/NextUpWidget.vue')),
    sources:   ['queue', 'workspaces', 'prefs'],
    count:     (widget) => home.counts[widget.id] ?? null,
  },
  'issue-list': {
    component: lazy(() => import(/* webpackChunkName: "my-work-lists" */ '../components/home/widgets/IssueListWidget.vue')),
    sources:   ['queue', 'workspaces', 'prefs', 'followed'],
    count:     (widget) => (queueDrawn() ? issueRows(home.queue.work, home.followed, widget.config).length : null),
  },
  workspaces: {
    component: lazy(() => import(/* webpackChunkName: "my-work-lists" */ '../components/home/widgets/WorkspacesWidget.vue')),
    sources:   ['workspaces', 'prefs'],
    count:     (widget) => (home.counts[widget.id] ?? (home.workspacesLoaded ? home.workspaces.filter((w) => widget.config.includeStopped || w.state !== 'stopped').length : null)),
  },
  dependabot: {
    component: lazy(() => import(/* webpackChunkName: "my-work-rota" */ '../components/home/widgets/DependabotWidget.vue')),
    sources:   ['workspaces'],
    count:     (widget) => {
      const held = dependabotOf(widget.config.repo || homeRepo());
      const show = new Set(widget.config.show);

      // A read that failed counts nothing: "0" would say there is nothing to fix.
      return held.loaded && !held.error ? (show.has('alerts') ? alertRows(held.groups, widget.config.minSeverity).length : 0) + (show.has('prs') ? held.prs.length : 0) : null;
    },
    prime: (widget) => {
      const repo = widget.config.repo || homeRepo();

      if (!dependabotOf(repo).loaded) {
        readDependabot(repo);
      }
    },
  },
  jira: {
    component: lazy(() => import(/* webpackChunkName: "my-work-rota" */ '../components/home/widgets/JiraWidget.vue')),
    sources:   [],
    count:     (widget) => {
      const wanted = new Set(widget.config.queues);

      return home.jira.queue?.configured ? (home.jira.queue.categories || []).filter((cat: Json) => wanted.has(cat.id)).reduce((n: number, cat: Json) => n + (Number(cat.total) || 0), 0) : null;
    },
    prime: () => {
      if (!home.jira.loaded) {
        readJira();
      }
    },
  },
  'hook-widget': {
    component: lazy(() => import(/* webpackChunkName: "my-work-hook-widget" */ '../components/home/widgets/HookWidget.vue')),
    sources:   [],
    count:     (widget) => home.counts[widget.id] ?? null,
  },
};
