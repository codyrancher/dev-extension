// The admission policies Workbench installs (ui-aggregator-install.mjs), asked: their CEL as JavaScript, for the few forms
// they use. A form it does not know throws, so an expression that is changed is never passed by a guess.
import { workbenchAccessObjects } from '../ui-aggregator-install.mjs';

function celToJs(expression) {
  return expression
    .replace(/has\(([\w.]+)\)/g, '($1 !== undefined)')
    .replace(/([\w.]+|'[^']*') in \[([^\]]*)\]/g, '[$2].includes($1)')
    .replace(/('[^']*') in (request\.userInfo\.groups)/g, '$2.includes($1)')
    .replace(/([\w.]+)\.exists\((\w+), /g, 'Object.keys($1).some(($2) => ')
    .replace(/\.contains\(/g, '.includes(');
}

/** What `policy` says of a request: `{ allowed, message }`. `params` is the ConfigMap its binding names. */
export function admissionAsked(policy, { object, request, params }) {
  const variables = {};
  // eslint-disable-next-line no-new-func
  const ask = (expression) => new Function('object', 'request', 'params', 'variables', `return (${ celToJs(expression) });`)(object, request, params, variables);

  for (const { name, expression } of policy.spec.variables) {
    // Lazy, as CEL reads them: `projectKey` is asked for nothing on a request that names no project.
    Object.defineProperty(variables, name, { get: () => ask(expression) });
  }
  const refused = policy.spec.validations.find((v) => ask(v.expression) !== true);

  return { allowed: !refused, message: refused?.message || '' };
}

export const { workbenchRolesPolicy, workbenchRolesBinding, workbenchNamespacesPolicy, workbenchNamespacesBinding } = workbenchAccessObjects();
export const askRoles = (asked) => admissionAsked(workbenchRolesPolicy, asked);
export const askNamespaces = (asked) => admissionAsked(workbenchNamespacesPolicy, asked);
