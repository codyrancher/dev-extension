// What the page reads in GET /me's answer (multi-user phase 2, P2.2 and P2.13): where the person's own documents are,
// and whether their record is finished. Plain JavaScript with no imports, so the page does not carry person-id.mjs and
// the secret-store rules behind it; tests/multiuser-p2-page.test.mjs holds meRecordNamespace to personIdNamespace.

/** The private namespace of Rancher user `id`, or '' for something that is not a user id: person-id.mjs's rule. */
export function meRecordNamespace(id) {
  return /^[a-z0-9]([a-z0-9-]{0,55}[a-z0-9])?$/.test(String(id || '')) ? `dev-u-${ id }` : '';
}

/**
 * The namespace the person's `kind` (`secrets`, `prefs`, `docs` or `automations`) is read from: theirs once the record's
 * `moved` names the kind, '' while it is still where it was before phase 2. An answer for someone other than `owner`
 * (the page's currentOwner) decides nothing.
 */
export function meRecordPlace(me, owner, kind) {
  if (!me || typeof me !== 'object' || !owner || me.owner !== owner || !Array.isArray(me.moved) || !me.moved.includes(kind)) {
    return '';
  }

  return meRecordNamespace(me.userId);
}

/**
 * Which form of Finish the person waits on, from GET /me: `needed` or `setup`, '' when they do not wait (design review
 * R2-B1, R3-B1). The legacy record's person never waits, whatever else the answer carries: their Workbench works as it
 * did until Finish.
 */
export function meRecordFinishForm(me) {
  if (!me || typeof me !== 'object' || me.legacy) {
    return '';
  }

  return me.finish === 'needed' || me.finish === 'setup' ? me.finish : '';
}

/** Whether the person's record is finished: GET /me answered with neither `legacy` nor `finish` (P2.13 part 2's rule). */
export function meRecordFinished(me) {
  return !!me && typeof me === 'object' && !!me.owner && !me.legacy && !meRecordFinishForm(me);
}
