// What builder A's follow-up to P3.10 (wave 4: a private workspace's `h-` conversation ids taken past dev-api) added to
// the three shipped services, in bytes. Measured (builder A, wave 4, 2026-12-11) as each generator's output before
// and after the one change: `p-` to `[ph]-` in each id pattern, 3 bytes apiece.
// - devApi: call-counter.mjs (execCallKey's fold of a conversation id), which dev-api inlines.
// - aggregator: dev-api-writes.mjs's `:c` (the page's writes on a conversation) and streams.mjs's UI_AGG_STREAM_ID
//   (its terminal and chat sockets). Exact: the aggregator's pins hold it with assert.equal.
// - extApi: call-counter.mjs again, which external-services-api inlines too.
export default { devApi: 3, aggregator: 6, extApi: 3 };
