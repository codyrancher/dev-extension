// A route's answer with a status of its own (designs/machines/p1-plan.md section 3: a machine made is 201, a
// password kept is 204). Every route answered 200 until the machine routes; this lets one say otherwise without a
// second dispatch. The status rides on the answer under a symbol, which JSON.stringify leaves out, so the body a
// page or a watch reads is the same either way.
//
// Inlined into server.mjs by gen-dev-api.mjs, so every top-level name starts with `routeStatus` or `ROUTE_STATUS`.

/** Where an answer carries its status. */
export const ROUTE_STATUS = Symbol('route status');

/** The status `answer` is sent with: its own when it says one in 2xx, else 200. */
export function routeStatusOf(answer) {
  const status = answer && typeof answer === 'object' ? answer[ROUTE_STATUS] : undefined;

  return Number.isInteger(status) && status >= 200 && status < 300 ? status : 200;
}
