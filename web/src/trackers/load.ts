// The only requests section 05 makes: snapshot files from this page's own origin, under /data/trackers/.
import { matchSite, siteFile } from './match';
import { parseMeta, parseSite, parseSites, parseTop, type Meta, type Site, type Top } from './parse';

/** Fetches one snapshot file. Null when it's absent or isn't JSON. No cookie and no Referer go with it. */
async function get(name: string): Promise<unknown> {
  try {
    const res = await fetch(`/data/trackers/${name}`, { credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (!res.ok || !(res.headers.get('content-type') ?? '').includes('json')) return null;
    return await res.json();
  } catch { return null; }
}

export interface Snapshot {
  meta: Meta;
  /** The site the visitor came from, when the snapshot has it. */
  site: Site | null;
  /** The stand-in sites, loaded only when `site` is null. */
  top: Top | null;
  /** True when the referrer's site name went out as the path of 1 request. Otherwise it never left the browser. */
  asked: boolean;
}

/**
 * `ref` is the referrer's host as the browser gave it. It is compared with the site list here, in the browser.
 * Only on a match does anything derived from it leave: the matched site's name, as the path of its own file.
 * Null when there's no snapshot at all.
 */
export async function loadSnapshot(ref: string | null): Promise<Snapshot | null> {
  const [metaRaw, sitesRaw] = await Promise.all([get('_meta.json'), ref ? get('_sites.json') : null]);
  const meta = parseMeta(metaRaw);
  if (!meta) return null;
  const file = siteFile(matchSite(ref, parseSites(sitesRaw) ?? []) ?? '');
  const site = file ? parseSite(await get(file)) : null;
  const top = site ? null : parseTop(await get('_top.json'));
  return site || top ? { meta, site, top, asked: !!file } : null;
}
