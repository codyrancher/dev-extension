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
