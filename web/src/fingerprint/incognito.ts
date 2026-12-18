export interface Incognito {
  /** The storage allowance the browser reported, in bytes. */
  quota: number;
}

interface Env {
  chromium: boolean;
  estimate?: () => Promise<{ quota?: number }>;
  /** `performance.memory.jsHeapSizeLimit`, which only Chromium has. */
  heapLimit?: number;
}

/**
 * Chromium gives a private window a storage allowance cut from memory, far smaller than the share of the
 * disk a normal window gets, and tells any page the number. Nothing is stored to find out.
 * Returns null unless the answer is clear: not Chromium, no number, or an allowance big enough to be either.
 * Then the page shows the fallback line and claims nothing.
 */
export async function detectIncognito(env: Env): Promise<Incognito | null> {
  try {
    if (!env.chromium || !env.estimate || !env.heapLimit) return null;
    const { quota } = await env.estimate();
    return typeof quota === 'number' && quota > 0 && quota < env.heapLimit ? { quota } : null;
  } catch { return null; }
}

export const gb = (bytes: number): string => {
  const g = bytes / 2 ** 30;
  return g >= 1 ? `${g.toFixed(1)} GB` : `${Math.round(bytes / 2 ** 20)} MB`;
};
