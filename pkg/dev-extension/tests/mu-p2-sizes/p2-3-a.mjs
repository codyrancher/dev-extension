// What builder A's half of P2.3 added to the three shipped services, in bytes: phase 2's migrations. Measured (builder
// A, wave 2, 2026-12-10) as dev-api.generated.ts unpacks, against HEAD 55bc1ccd97: the bundle grew 84,080, of which
// D's migrate-p2-automations.mjs is 14,009 (p2-3-d) and C's two modules 21,364 (p2-3-c), so 48,707 is A's wave 2,
// split by source lines changed: 34,275 here, the lines that hand C's and D's modules their deps included. migrate-p2.mjs (the registry's five entries and their labels), migrate-p2-owners.mjs and migrate-p2-docs.mjs
// (about 17,000 together); the runner's label, count, kept, applied, verify and reports for plan, and each phase 1
// module's label and count (about 3,500); and server.mjs's wiring (about 12,500): the owners kinds (Installations,
// definitions, rows, Assistant, the changelog, Dependabot, triage and review documents), the docs documents and
// writes, personMovedSet, the counts per person and `unowned`, the migration routes' person, verify and OpenAPI.
// - devApi +2,618 for the fixes after the Finish on N=15 (builder A, 2026-12-10, handoffs/p2-fix-n15-a.md), each file
//   through terser with server-bundle's options:
//   - server.mjs +2,140 (35,019 against 32,879 over 15e3526c3f before them): the counts read every place whoever asks
//     and whether or not Finish is applied (every active record, the folder kinds in the old place and each person's
//     own); a run's `owner`; the owners step's runs kind; and each kind keeping the name its stamp replaced beside it
//     (`ownerWas`, `owner-was`) and putting it back on restore.
//   - migrate-p2-owners.mjs +478 against a0026d38fa (C's module, changed at the coordinator's word): restore puts back
//     the name a record keeps when its hash is the line's `from`, and leaves an older build's stamp on a record that
//     had a name. 34,275 + 2,618.
// Each builder's half of a shared step has a record of its own, so writing one never touches another's line;
// tests/multiuser-p2-share.mjs sums every record.
//
// - devApi: dev-api's shipped source, whole pieces and changes inside existing code together (the pins subtract it
//   as part of AFTER_P5B_SCATTERED, and they only bound dev-api from above, so a little over is safe).
// - aggregator: ui-aggregator-api as the PUT carries it (JSON.stringify of its body). Exact: four pins hold it with
//   assert.equal.
// - extApi: external-services-api's shipped server (part of AFTER_P5B_EXT_SCATTERED).
//
// Say beside a number what it is made of, as after-p5b-share.mjs does.
//
// A's M13 fix (handoffs/p2-fix-m13-a.md), measured (2026-12-10) as dev-api's shipped source over 326e84e80d with only
// migrate-p2.mjs and migrate-p2-docs.mjs changed: +711. migrateP2Newest (the newest save of each key wins, shared by the
// three copy migrations), person-docs asking it, and its `replaced` report.
//
// A's N=25 fix (same handoff), measured the same way with only health's store probe changed: -51. The probe asks ext-api's
// own read (`list` of dev-system's secrets for a store not moved) and no longer names the old store.
export default { devApi: 37_553, aggregator: 0, extApi: 0 };
