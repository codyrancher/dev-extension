// Multi-user phase 3 R2 (P3.13, dev-api half): deleting the R1 fallbacks, borrowed counters, and decision 2 refusal.
// - devApi -4,394: removed agent-borrowed.mjs, personAgentPlaces, agentNotYours, agentIsTheirs, AUTO_NOT_THEIRS,
//   agentBorrowedTick, and /system/calls borrowedWhere (1,721,542 -> 1,717,148 shipped bytes).
// - aggregator 0 (recorded in p3-13-b.mjs: -2,729).
// - extApi 0.
export default { devApi: -4_394, aggregator: 0, extApi: 0 };
