export function createRateLimiter() {
  const buckets = new Map();
  return function hit(key, limit, windowMs) {
    const now = Date.now();
    if (buckets.size > 10000) buckets.clear();
    const fresh = (buckets.get(key) || []).filter((t) => now - t < windowMs);
    if (fresh.length >= limit) {
      buckets.set(key, fresh);
      const retryAfter = Math.max(1, Math.ceil((fresh[0] + windowMs - now) / 1000));
      return { ok: false, remaining: 0, retryAfter, limit };
    }
    fresh.push(now);
    buckets.set(key, fresh);
    return { ok: true, remaining: limit - fresh.length, retryAfter: 0, limit };
  };
}
