/**
 * A read that fails or never answers must not hold the page back: main.ts waits on the fingerprint
 * before it builds a single section. After `ms` the read counts as missing and `fallback` stands in.
 */
export function within<T>(read: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    read.then((v) => { clearTimeout(timer); resolve(v); }, () => { clearTimeout(timer); resolve(fallback); });
  });
}
