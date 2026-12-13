/** Tiny per-isolate TTL cache. Keeps provider calls (and cost) down for repeated quotes and searches. */
const store = new Map();
const MAX_ENTRIES = 500;

export function cacheGet(key, now = Date.now()) {
  const hit = store.get(key);
  if (!hit) return undefined;
  if (hit.expires <= now) {
    store.delete(key);
    return undefined;
  }
  return hit.value;
}

export function cacheSet(key, value, ttlMs, now = Date.now()) {
  if (store.size >= MAX_ENTRIES) {
    for (const [k, v] of store) {
      if (v.expires <= now) store.delete(k);
    }
    if (store.size >= MAX_ENTRIES) store.delete(store.keys().next().value);
  }
  store.set(key, { value, expires: now + ttlMs });
}

export function cacheClear() {
  store.clear();
}
