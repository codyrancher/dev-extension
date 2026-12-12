// Multi-user phase 4 R2 (P4.11): closing S11 browser exception and removing pre-Finish fallbacks.
// Measured against 0.3.919 (ca1b36215a):
// - dev-api unpacked: 1,796,997 -> 1,795,212 (-1,785 bytes)
// - dev-api asSent:     622,503 ->   621,935 (-568 bytes)
// Includes:
// - network-policies.mjs: networkPoliciesGithubBrowser admits only dev-api (9222/3000) and apiserverSources (3000), closing S11.
// - migrate-p4-browser.mjs & server.mjs: removed borrowedBrowserDirect, borrowed.browserDirect, browserAdoptApplied, and pre-Finish dev-system/dev-github-signin & dev-browser-contexts fallbacks.
export default { devApi: -1_785, devApiAsSent: -568, aggregator: 0, extApi: 0 };
