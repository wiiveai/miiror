// Step 1, with no I/O: joins the site lists to the tracker database and returns the files to write.

// A site or tracker domain becomes a file name and a DNS question, so it must be a plain hostname:
// lowercase letters, digits and hyphens in dot-separated labels of 1 to 63 characters, 253 at most in all.
// No slash, no backslash, no empty label, so no "." or ".." path segment can come out of it.
const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const SITE = new RegExp(`^(?=.{1,253}$)${LABEL}(?:\\.${LABEL})+$`);
export const isHostname = s => typeof s === 'string' && SITE.test(s);
const round = n => Math.round(n * 1000) / 1000;

export function sitePath(site) {
  if (!isHostname(site)) throw new Error(`not a hostname, so not a file name: ${JSON.stringify(site)}`);
  return `${site.slice(0, 2)}/${site}.json`;
}

/** Indexes the tracker database rows: tracker id -> { company, category, domains }. */
export function indexDb(db, cfg) {
  const category = new Map(db.categories.map(c => [c.id, c.name]));
  const company = new Map(db.companies.map(c => [c.id, c.name]));
  const domains = new Map();
  for (const d of db.tracker_domains) {
    const host = String(d.domain || '').toLowerCase();
    if (!isHostname(host)) continue;
    if (!domains.has(d.tracker)) domains.set(d.tracker, []);
    domains.get(d.tracker).push(host);
  }
  const trackers = new Map();
  for (const t of db.trackers) {
    const cat = category.get(t.category_id);
    const name = company.get(t.company_id);
    // No company, no category label or no domain: the row is hidden, never guessed.
    if (!name || !cat || !cfg.categories[cat] || cfg.skipCategories.includes(cat)) continue;
    const own = domains.get(t.id);
    if (!own) continue;
    trackers.set(t.id, { companyId: t.company_id, company: name, category: cat, domains: own });
  }
  return trackers;
}

function siteFile(site, category, rows, trackers, stats, cfg) {
  const by = new Map();
  for (const r of rows) {
    const t = trackers.get(r.tracker);
    if (!t) continue;
    let c = by.get(t.companyId);
    if (!c) by.set(t.companyId, c = { id: t.companyId, company: t.company, share: 0, cats: new Map(), sig: new Map(), domains: new Set() });
    const share = Number(r.site_proportion) || 0;
    c.share = Math.max(c.share, share);
    c.cats.set(t.category, Math.max(c.cats.get(t.category) || 0, share));
    t.domains.forEach(d => c.domains.add(d));
    const st = stats.get(r.tracker);
    if (st) for (const [key, s] of Object.entries(cfg.signals)) {
      const v = Number(st[s.column]) || 0;
      if (v >= cfg.collectsAt) c.sig.set(key, Math.max(c.sig.get(key) || 0, v));
    }
  }
  const companies = [...by.values()]
    .sort((a, b) => b.share - a.share || a.id.localeCompare(b.id))
    .map(c => ({
      id: c.id,
      company: c.company,
      share: round(c.share),
      categories: [...c.cats].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(x => x[0]),
      collects: Object.keys(cfg.signals).filter(k => c.sig.has(k)).map(k => ({ signal: k, share: round(c.sig.get(k)) })),
      domains: [...c.domains].sort(),
    }));
  const out = { site };
  if (category && category !== 'Uncategorized') out.category = category;
  out.companies = companies;
  return out;
}

function pickTop(files, order, cfg) {
  const ok = s => files.has(s) && files.get(s).companies.length >= cfg.top.minCompanies;
  const top = {};
  for (const kind of ['news', 'shopping', 'social']) {
    const rule = cfg.top[kind];
    // Named sites first, in order. Then the most visited site in the dataset's own category.
    const site = (rule.sites || []).find(ok) || (rule.category && order.find(s => ok(s) && files.get(s).category === rule.category));
    if (!site) throw new Error(`no ${kind} site with ${cfg.top.minCompanies} companies for _top.json`);
    top[kind] = files.get(site);
  }
  return top;
}

/**
 * sites: [{site, category, popularity}] · siteTrackers: [{site, tracker, site_proportion}]
 * trackerStats: [{tracker, ...signal columns}] · db: readDump() output
 * Returns { files: Map<relative path, object> } holding every site file plus _top, _sites and _meta.
 */
export function buildSnapshot({ sites, siteTrackers, trackerStats, db, cfg, now = new Date() }) {
  const trackers = indexDb(db, cfg);
  const stats = new Map(trackerStats.map(r => [r.tracker, r]));

  const order = sites
    .filter(s => isHostname(s.site))
    .sort((a, b) => Number(b.popularity) - Number(a.popularity) || a.site.localeCompare(b.site))
    .slice(0, cfg.maxSites);
  const category = new Map(order.map(s => [s.site, s.category]));

  const rows = new Map();
  let seen = 0, named = 0;
  for (const r of siteTrackers) {
    if (!category.has(r.site)) continue;
    seen++;
    if (trackers.has(r.tracker)) named++;
    if (!rows.has(r.site)) rows.set(r.site, []);
    rows.get(r.site).push(r);
  }

  const bySite = new Map();
  const companies = new Set();
  for (const { site } of order) {
    const f = siteFile(site, category.get(site), rows.get(site) || [], trackers, stats, cfg);
    if (!f.companies.length) continue; // nothing we can name: no file, the page falls back to _top
    f.companies.forEach(c => companies.add(c.id));
    bySite.set(site, f);
  }

  const { source, names } = cfg;
  const meta = {
    source: source.name,
    version: source.version,
    licence: source.licence,
    licenceUrl: source.licenceUrl,
    line: `Tracker data: ${source.name} by ${source.publisher}, ${source.version}, ${source.licence}. Company names: ${names.name}, ${names.version}, ${names.licence}. miiror joined and trimmed them.`,
    sources: [
      { use: 'Which trackers load on which site, and how often each one sends an ID', name: source.name, publisher: source.publisher, url: source.url, version: source.version, region: source.region, licence: source.licence, licenceUrl: source.licenceUrl, sha256: Object.fromEntries(Object.entries(source.files).map(([k, f]) => [k, f.sha256])) },
      { use: 'Company, category and domains for each tracker', name: names.name, publisher: names.publisher, url: names.url, version: names.version, commit: names.commit, licence: names.licence, licenceUrl: names.licenceUrl, sha256: names.sha256 },
    ],
    changes: 'Joined, trimmed to the top sites and rounded by miiror. Trackers the older company list does not name are left out.',
    generatedAt: now.toISOString(),
    sites: bySite.size,
    sitesInSource: order.length,
    companies: companies.size,
    trackerRows: { seen, named },
    categories: cfg.categories,
    signals: Object.fromEntries(Object.entries(cfg.signals).map(([k, s]) => [k, s.text])),
    collectsAt: cfg.collectsAt,
  };

  const files = new Map();
  for (const [site, f] of bySite) files.set(sitePath(site), f);
  files.set('_top.json', pickTop(bySite, order.map(s => s.site), cfg));
  files.set('_sites.json', [...bySite.keys()].sort());
  files.set('_meta.json', meta);
  return { files, meta };
}
