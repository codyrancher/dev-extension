// The admission policies Workbench installs (ui-aggregator-install.mjs), asked: their CEL as JavaScript, for the few forms
// they use. A form it does not know throws, so an expression that is changed is never passed by a guess. And a field that
// is not there throws, as in CEL: under `failurePolicy: Fail` that refuses the request, whoever's it is.
import { workbenchAccessObjects } from '../ui-aggregator-install.mjs';

function celToJs(expression) {
  return expression
    .replace(/has\(([\w.]+)\.(\w+)\)/g, "held($1, '$2')")
    .replace(/([\w.]+|'[^']*') in \[([^\]]*)\]/g, '[$2].includes($1)')
    .replace(/('[^']*') in (request\.userInfo\.groups)/g, '$2.includes($1)')
    .replace(/('[^']*') in ([\w.]+\.labels)/g, 'held($2, $1)')
    .replace(/\)\.exists\((\w+), /g, ').some(($1) => ')
    .replace(/([\w.]+)\.exists\((\w+), /g, 'Object.keys($1).some(($2) => ')
    .replace(/\.contains\(/g, '.includes(');
}

const held = (o, key) => Object.hasOwn(o, key);

/** `value` with a throw for each field it does not have. */
function strict(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? new Proxy(value, {
    get(target, key) {
      if (typeof key === 'string' && !Object.hasOwn(target, key)) {
        throw new Error(`no such key: ${ key }`);
      }

      return strict(target[key]);
    },
  }) : value;
}

/** The authorizer of CEL: whether whoever asks `may` do one verb to one resource, and what it was asked. */
function authorizerOf(may, asked) {
  return {
    group: (group) => ({ resource: (resource) => ({ check: (verb) => ({ allowed: () => (asked.push([verb, group, resource]), may) }) }) }),
  };
}

/**
 * What `policy` says of a request: `{ allowed, message, asked }`. `namespace` is the one the object is in, `may` whether
 * whoever asks may do everything, and `asked` what the apiserver was asked of them.
 */
export function admissionAsked(policy, {
  object, request, namespace = { metadata: { name: 'local-p-any' } }, may = false,
}) {
  const variables = {};
  const asked = [];
  const given = {
    object: strict(object), request: strict(request), namespaceObject: strict(namespace), authorizer: authorizerOf(may, asked), variables, held,
  };
  // eslint-disable-next-line no-new-func
  const ask = (expression) => new Function(...Object.keys(given), `return (${ celToJs(expression) });`)(...Object.values(given));

  for (const { name, expression } of policy.spec.variables) {
    // Lazy, as CEL reads them: the apiserver is asked of nobody whose request is not about Workbench.
    Object.defineProperty(variables, name, { get: () => ask(expression) });
  }
  const refused = policy.spec.validations.find((v) => ask(v.expression) !== true);

  return { allowed: !refused, message: refused?.message || '', asked };
}

export const {
  workbenchRolesPolicy, workbenchRolesBinding, workbenchNamespacesPolicy, workbenchNamespacesBinding, workbenchCommandsPolicy, workbenchCommandsBinding,
} = workbenchAccessObjects();
export const askRoles = (asked) => admissionAsked(workbenchRolesPolicy, asked);
export const askNamespaces = (asked) => admissionAsked(workbenchNamespacesPolicy, asked);
export const askCommands = (asked) => admissionAsked(workbenchCommandsPolicy, asked);
