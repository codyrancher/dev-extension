// What P2.12 added to the three shipped services, in bytes: the Lab, Releases, VPN status, the release runner and the
// skills snapshot read as a named person.
// Each step has a record of its own, so writing one never touches another's line; tests/multiuser-p2-share.mjs
// sums every record.
//
// - devApi: dev-api's shipped source, whole pieces and changes inside existing code together (the pins subtract it
//   as part of AFTER_P5B_SCATTERED, and they only bound dev-api from above, so a little over is safe).
// - aggregator: ui-aggregator-api as the PUT carries it (JSON.stringify of its body). Exact: four pins hold it with
//   assert.equal.
// - extApi: external-services-api's shipped server (part of AFTER_P5B_EXT_SCATTERED).
//
// Say beside a number what it is made of, as after-p5b-share.mjs does.
//
// C built the module half (handoffs/p2-12-c.md), measured as dev-api's shipped source with and without it over the
// same server.mjs: 1,172. releases-read.mjs's releasesHeldBy, RELEASES_NO_TOKEN and the no-token error first in
// releasesGithubErrors (464); lab-status.mjs's labPagesBy (708).
//
// A wired server.mjs (handoffs/p2-12-a.md), measured (builder A, wave 3, 2026-12-10) as A's growth over 15e3526c3f
// through terser with server-bundle's options, 36,581, less the 33,969 already in P2.7's to P2.11's records: 2,612.
// releasesHeld and a pull request's kept checks (releasesTests) per reader under people.run, and labPage per
// (person, page) with its ask and `needs`; vpnStatus, vpnRequest and labAnswers with the named person's store;
// aiSkillsFiles per owner (aiSkillsHeld, aiSkillsShas, aiSkillsCommit, aiSkillsRead, aiSkillsUnreadable), Workbench's
// default as `built-in`, GET /skills' source and failure the caller's, the mirror's read the adopted person's; the
// release runner's owner on the shipped entry and the lock, its GitHub reads and the Job's commit name as them, and
// Ship's check from the workspace owner's store. 1,172 + 2,612.
export default { devApi: 3_784, aggregator: 0, extApi: 0 };
