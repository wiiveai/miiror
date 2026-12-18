// Checks the snapshot files before the page shows them. A field that doesn't fit is dropped, never guessed.
import { isHostname } from './match';

export interface Place { city?: string; region?: string; country?: string; countryName?: string }
export interface Company { company: string; share: number; categories: string[]; collects: string[]; servers: Place[] }
export interface Site { site: string; companies: Company[] }
export interface Meta {
  /** The credit CC BY 4.0 asks for, as the job wrote it. */
  line: string;
  /** The dataset's category -> a short label. */
  categories: Record<string, string>;
  /** A signal the dataset measured -> the sentence for it. */
  signals: Record<string, string>;
  /** Printed whenever a server place is shown. */
  geoNote: string | null;
}
export const KINDS = ['news', 'shopping', 'social'] as const;
export type Kind = (typeof KINDS)[number];
export type Top = Partial<Record<Kind, Site>>;

const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown, max = 200): string | null => (typeof v === 'string' && v.trim() && v.length <= max ? v.trim() : null);
const texts = (v: unknown): Record<string, string> => {
  const out: Record<string, string> = {};
  if (obj(v)) for (const [k, s] of Object.entries(v)) { const t = text(s); if (t) out[k] = t; }
  return out;
};

export function parseMeta(v: unknown): Meta | null {
  if (!obj(v)) return null;
  const line = text(v.line, 600);
  if (!line) return null;
  return { line, categories: texts(v.categories), signals: texts(v.signals), geoNote: obj(v.geo) ? text(v.geo.note, 300) : null };
}

export function parseSites(v: unknown): string[] | null {
  return Array.isArray(v) ? v.filter(isHostname) : null;
}

function parsePlace(v: unknown): Place | null {
  if (!obj(v)) return null;
  const p: Place = {};
  for (const k of ['city', 'region', 'country', 'countryName'] as const) { const t = text(v[k], 80); if (t) p[k] = t; }
  return p.city || p.countryName ? p : null;
}

function parseCompany(v: unknown): Company | null {
  if (!obj(v)) return null;
  const company = text(v.company, 80);
  if (!company) return null;
  const share = typeof v.share === 'number' && v.share >= 0 && v.share <= 1 ? v.share : 0;
  const list = (a: unknown) => (Array.isArray(a) ? a : []);
  return {
    company, share,
    categories: list(v.categories).filter((c): c is string => typeof c === 'string'),
    collects: list(v.collects).flatMap((c) => (obj(c) && typeof c.signal === 'string' ? [c.signal] : [])),
    servers: list(v.servers).flatMap((s) => parsePlace(s) ?? []),
  };
}

/** One site file. Null when it names no site or no company: the page then has nothing real to show for it. */
export function parseSite(v: unknown): Site | null {
  if (!obj(v) || !isHostname(v.site) || !Array.isArray(v.companies)) return null;
  const companies = v.companies.flatMap((c) => parseCompany(c) ?? []).sort((a, b) => b.share - a.share);
  return companies.length ? { site: v.site, companies } : null;
}

export function parseTop(v: unknown): Top | null {
  if (!obj(v)) return null;
  const top: Top = {};
  for (const k of KINDS) { const s = parseSite(v[k]); if (s) top[k] = s; }
  return Object.keys(top).length ? top : null;
}
