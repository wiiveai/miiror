// Pure helpers for section 05: match the referrer's host to a site in the snapshot, and name its file.

const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const HOST = new RegExp(`^(?=.{1,253}$)${LABEL}(?:\\.${LABEL})+$`);

/** A plain hostname, the same rule jobs/trackers uses for a site file's name. */
export const isHostname = (s: unknown): s is string => typeof s === 'string' && HOST.test(s);

/**
 * The snapshot site a host belongs to: the host itself, or the longest parent of it on the list.
 * `www.news.example` finds `news.example`. Null when nothing on the list fits.
 */
export function matchSite(host: string | null, sites: readonly string[] | ReadonlySet<string>): string | null {
  if (!host) return null;
  const h = host.toLowerCase().replace(/\.$/, '');
  if (!isHostname(h)) return null;
  const set: ReadonlySet<string> = sites instanceof Set ? sites : new Set(sites as readonly string[]);
  const labels = h.split('.');
  // Never fewer than 2 labels: a bare suffix such as "example" is not a site.
  for (let i = 0; i <= labels.length - 2; i++) {
    const site = labels.slice(i).join('.');
    if (set.has(site)) return site;
  }
  return null;
}

/** `<first 2 chars>/<site>.json`, as jobs/trackers writes it. Null for anything that isn't a plain hostname. */
export function siteFile(site: string): string | null {
  return isHostname(site) ? `${site.slice(0, 2)}/${site}.json` : null;
}
