// Shared Kubernetes ConfigMap and Secret upsert helpers (PATCH/PUT -> 404 -> POST).
//
// Merge-patch uses `null` values to delete keys, while Kubernetes POST rejects null entries in
// `data` / `stringData`; strip nulls when falling back to create.

function k8sUpsertStripNulls(obj) {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== null));
}

/**
 * Upsert a ConfigMap: PATCH (or PUT) first, creating via POST on 404.
 * Non-404 errors are rethrown; when `retryOnConflict` is set, a 409 on POST retries the update.
 */
export async function k8sUpsertConfigMap(k8sFn, {
  namespace, name, data, labels, method = 'PATCH', retryOnConflict = false,
}) {
  const base = `/api/v1/namespaces/${ namespace }/configmaps`;
  const metadata = { namespace, name, ...(labels ? { labels } : {}) };
  const createBody = JSON.stringify({
    apiVersion: 'v1',
    kind:       'ConfigMap',
    metadata,
    data:       k8sUpsertStripNulls(data),
  });
  const updateBody = method === 'PUT' ? createBody : JSON.stringify({ data });
  const update = () => k8sFn(`${ base }/${ name }`, { method, body: updateBody });

  try {
    return await update();
  } catch (e) {
    if (e?.status !== 404) {
      throw e;
    }
    try {
      return await k8sFn(base, { method: 'POST', body: createBody });
    } catch (made) {
      if (retryOnConflict && made?.status === 409) {
        return update();
      }
      throw made;
    }
  }
}

/**
 * Upsert a Secret: PATCH (or PUT) first, creating via POST on 404.
 * Non-404 errors are rethrown; when `retryOnConflict` is set, a 409 on POST retries the update.
 */
export async function k8sUpsertSecret(k8sFn, {
  namespace, name, data, stringData, type = 'Opaque', labels, method = 'PATCH', retryOnConflict = false,
}) {
  const base = `/api/v1/namespaces/${ namespace }/secrets`;
  const metadata = { namespace, name, ...(labels ? { labels } : {}) };
  const patchPayload = {
    ...(data !== undefined ? { data } : {}),
    ...(stringData !== undefined ? { stringData } : {}),
  };
  const createBody = JSON.stringify({
    apiVersion: 'v1',
    kind:       'Secret',
    type,
    metadata,
    ...(data !== undefined ? { data: k8sUpsertStripNulls(data) } : {}),
    ...(stringData !== undefined ? { stringData: k8sUpsertStripNulls(stringData) } : {}),
  });
  const updateBody = method === 'PUT' ? createBody : JSON.stringify(patchPayload);
  const update = () => k8sFn(`${ base }/${ name }`, { method, body: updateBody });

  try {
    return await update();
  } catch (e) {
    if (e?.status !== 404) {
      throw e;
    }
    try {
      return await k8sFn(base, { method: 'POST', body: createBody });
    } catch (made) {
      if (retryOnConflict && made?.status === 409) {
        return update();
      }
      throw made;
    }
  }
}
