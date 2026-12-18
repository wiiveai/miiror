/** Only the host of the page that linked here. Null for a typed link, a bookmark, or a reload of this page. */
export function readReferrer(referrer: string, ownHost = ''): string | null {
  try {
    const host = referrer ? new URL(referrer).hostname : '';
    return host && host !== ownHost ? host : null;
  } catch { return null; }
}
