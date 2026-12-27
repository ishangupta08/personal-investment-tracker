// In-memory cache for public market data fetched during this session.
// Concurrent callers share one request; a failed request is forgotten so the next call retries.

const entries = new Map<string, Promise<unknown>>();

export function sessionCache<T>(key: string, load: () => Promise<T>): Promise<T> {
  let p = entries.get(key) as Promise<T> | undefined;
  if (!p) {
    p = load();
    entries.set(key, p);
    p.catch(() => entries.delete(key));
  }
  return p;
}
