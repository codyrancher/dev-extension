// Which API group this page's cluster uses for ui-aggregator-api, and what follows from it. names.mjs holds the
// group; this is the page's side of it, kept out of names.mjs so the process scripts/gen-ui-aggregator-api.mjs
// packs stays its size: a page module that spells a path once re-spells it when the page chooses (uiAggOnGroup),
// the choice from what the cluster registered (uiAggGroupFor), and the env that tells the process (uiAggGroupEnv).
// A plain module, for the node tests.
import {
  UI_AGG_GROUP, UI_AGG_GROUP_FIRST, UI_AGG_GROUP_NEUTRAL, uiAggUseGroup,
} from './ui-aggregator-api/names.mjs';

export const UI_AGG_GROUPS = [UI_AGG_GROUP_NEUTRAL, UI_AGG_GROUP_FIRST];

const watchers = [];

/** Whether install-names.ts has chosen this page's group, and who is waiting for it. */
let chosen = false;
let choosing = null;
const onChosen = [];

/**
 * True once this page's group is chosen, waiting up to `waitMs` for it; false after that, and then at once
 * on every later call until it is chosen. A read through the aggregator waits for this (P1.3): one sent to
 * the first group's path on a cluster that serves the neutral one is a 404, which would hold the page on
 * dev-api's service proxy for the rest of its life.
 */
export function uiAggGroupReady(waitMs = 3_000) {
  if (chosen) {
    return Promise.resolve(true);
  }
  choosing ||= new Promise((resolve) => {
    const timer = setTimeout(resolve, waitMs);

    onChosen.push(() => {
      clearTimeout(timer);
      resolve();
    });
  });

  return choosing.then(() => chosen);
}

/** Whether install-names.ts has chosen this page's group: uiAggGroupReady's answer, without waiting. */
export function uiAggGroupChosen() {
  return chosen;
}

/** Run `watch` now and each time the group changes: for a path a module spells once. */
export function uiAggOnGroup(watch) {
  watchers.push(watch);
  watch(UI_AGG_GROUP);
}

/** Use `group`, one of UI_AGG_GROUPS, from here on (install-names.ts). */
export function uiAggChooseGroup(group) {
  if (!UI_AGG_GROUPS.includes(group)) {
    throw new Error(`${ group } is not one of ${ UI_AGG_GROUPS.join(', ') }`);
  }
  chosen = true;
  onChosen.splice(0).forEach((resolve) => resolve());
  if (group === UI_AGG_GROUP) {
    return;
  }
  uiAggUseGroup(group);
  watchers.forEach((watch) => watch(group));
}

/**
 * The group for a cluster, from which groups it has registered (`true`, `false`): the first one only while
 * it is registered and the neutral one is not, so a new installation, or one made again after its removal,
 * registers the neutral one.
 */
export function uiAggGroupFor({ neutral, first }) {
  return first && !neutral ? UI_AGG_GROUP_FIRST : UI_AGG_GROUP_NEUTRAL;
}

/** The env that tells the process its group: none for the first group, so a Deployment written before the choice is unchanged. */
export function uiAggGroupEnv() {
  return UI_AGG_GROUP === UI_AGG_GROUP_FIRST ? [] : [{ name: 'UI_AGG_GROUP', value: UI_AGG_GROUP }];
}
