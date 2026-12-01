// "Where should this workspace run?" (RancherPicker.vue), decided before it is asked: whether there is a question at
// all, and which card is chosen when it opens (the fresh-install test, C3). Pure, for node tests.

/**
 * From the picker's rows (`{ value, kind, ready }`, this Rancher's kind `host`) and the Rancher last picked (`current`,
 * '' for none): `only`, the one place there is to run (or null when the person has a choice to make); `selected`, the
 * card chosen when the modal opens; `remembered`, whether that is the last choice (only then does the modal say so).
 *
 * The last choice stands while it is still up. Otherwise this Rancher is chosen, else the first one that is up, so Start
 * here is never disabled on a list that has somewhere to start. A list that could not be read at all is this Rancher's
 * own default, as a start with no picker mounted is.
 */
export function pickerChoice(rows = [], current = '') {
  const list = Array.isArray(rows) ? rows : [];
  const ready = list.filter((r) => r && r.ready);
  const kept = !!current && ready.some((r) => r.value === current);
  const selected = kept ? current : ((ready.find((r) => r.kind === 'host') || ready[0])?.value ?? '');

  if (!list.length) {
    return { only: current || '', selected: current || '', remembered: false };
  }

  return {
    only:       list.length === 1 && ready.length === 1 ? ready[0].value : null,
    selected,
    remembered: kept,
  };
}
