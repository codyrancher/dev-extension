// Shared Kubernetes ConfigMap and Secret upsert helpers (PATCH/PUT -> 404 -> POST).
//
// Merge-patch uses `null` values to delete keys, while Kubernetes POST rejects null entries in
// `data` / `stringData`; strip nulls when falling back to create.

function k8sUpsertStripNulls(obj) {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== null));
}

/**
 * PATCH (or PUT) `plural`/`name` in `namespace`, creating it by POST when it is not there. Any other failure is thrown;
 * with `retryOnConflict`, one made by somebody else in between (a 409 on the POST) is updated instead.
 */
async function k8sUpsert(k8sFn, { plural, namespace, name, create, patch, method, retryOnConflict }) {
  const base = `/api/v1/namespaces/${ namespace }/${ plural }`;
  const update = () => k8sFn(`${ base }/${ name }`, { method, body: JSON.stringify(method === 'PUT' ? create : patch) });

  try {
    return await update();
  } catch (e) {
    if (e?.status !== 404) {
      throw e;
    }
    try {
      return await k8sFn(base, { method: 'POST', body: JSON.stringify(create) });
    } catch (made) {
      if (retryOnConflict && made?.status === 409) {
        return update();
      }
      throw made;
    }
  }
}

export function k8sUpsertConfigMap(k8sFn, {
  namespace, name, data, labels, method = 'PATCH', retryOnConflict = false,
}) {
  return k8sUpsert(k8sFn, {
    plural: 'configmaps',
    namespace,
    name,
    create: {
      apiVersion: 'v1', kind: 'ConfigMap', metadata: { namespace, name, ...(labels ? { labels } : {}) }, data: k8sUpsertStripNulls(data),
    },
    patch: { data },
    method,
    retryOnConflict,
  });
}

export function k8sUpsertSecret(k8sFn, {
  namespace, name, data, stringData, type = 'Opaque', labels, method = 'PATCH', retryOnConflict = false,
}) {
  return k8sUpsert(k8sFn, {
    plural: 'secrets',
    namespace,
    name,
    create: {
      apiVersion: 'v1',
      kind:       'Secret',
      type,
      metadata:   { namespace, name, ...(labels ? { labels } : {}) },
      ...(data !== undefined ? { data: k8sUpsertStripNulls(data) } : {}),
      ...(stringData !== undefined ? { stringData: k8sUpsertStripNulls(stringData) } : {}),
    },
    patch: { data, stringData },
    method,
    retryOnConflict,
  });
}
