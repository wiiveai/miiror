import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { isHostname, matchSite, siteFile } from '../src/trackers/match';
import { parseMeta, parseSite, parseSites, parseTop } from '../src/trackers/parse';
import { MAX_NODES, category, collects, percent, place, slots } from '../src/trackers/view';

const fixture = (name: string): unknown => JSON.parse(readFileSync(fileURLToPath(new URL(`../fixtures/trackers/${name}`, import.meta.url)), 'utf8'));
const SITES = ['bbc.example', 'news.example', 'shop.co.example', 'x.example'];

describe('matchSite', () => {
  it('finds the host itself', () => expect(matchSite('news.example', SITES)).toBe('news.example'));
  it('finds the site a subdomain belongs to', () => {
    expect(matchSite('www.news.example', SITES)).toBe('news.example');
    expect(matchSite('m.live.news.example', SITES)).toBe('news.example');
  });
  it('prefers the longest match', () => expect(matchSite('www.news.example', [...SITES, 'www.news.example'])).toBe('www.news.example'));
  it('ignores case and a trailing dot', () => expect(matchSite('WWW.News.Example.', SITES)).toBe('news.example'));
  it('takes a Set', () => expect(matchSite('www.x.example', new Set(SITES))).toBe('x.example'));
  it('does not match a different site that ends the same way', () => {
    expect(matchSite('fakenews.example', SITES)).toBeNull();
    expect(matchSite('news.example.evil.test', SITES)).toBeNull();
  });
  it('never matches a bare suffix, even one on the list', () => {
    expect(matchSite('www.other.example', [...SITES, 'example'])).toBeNull();
    expect(matchSite('example', ['example'])).toBeNull();
  });
  it('is null for no referrer, an address, or anything that is not a hostname', () => {
    for (const h of [null, '', 'localhost', '203.0.113.7:8080', '[2001:db8::1]', 'news.example/../../etc', 'news_.example', '../news.example', 'a..example'])
      expect(matchSite(h, [...SITES, 'localhost', '203.0.113.7:8080', 'news.example/../../etc']), String(h)).toBeNull();
  });
  it('matches against an empty list as nothing', () => expect(matchSite('news.example', [])).toBeNull());
});

describe('siteFile', () => {
  it('names the file the way jobs/trackers writes it', () => {
    expect(siteFile('news.example')).toBe('ne/news.example.json');
    expect(siteFile('x.example')).toBe('x./x.example.json');
  });
  it('refuses anything that is not a plain hostname', () => {
    for (const s of ['', '..', '../x', 'a/b.example', 'news.example/', 'NEWS.example', '.example', 'a b.example', 'a%2f.example']) expect(siteFile(s), s).toBeNull();
    expect(isHostname('a'.repeat(64) + '.example')).toBe(false);
  });
});

describe('parse', () => {
  const meta = parseMeta(fixture('_meta.json'))!;
  it('reads the fixture snapshot', () => {
    expect(meta.line).toMatch(/^Tracker data: .*CC BY 4\.0/);
    expect(parseSites(fixture('_sites.json'))).toContain('news.example');
    const site = parseSite(fixture('ne/news.example.json'))!;
    expect(site.site).toBe('news.example');
    expect(site.companies).toHaveLength(10);
    expect(site.companies.map((c) => c.share)).toEqual([...site.companies.map((c) => c.share)].sort((a, b) => b - a));
    expect(Object.keys(parseTop(fixture('_top.json'))!)).toEqual(['news', 'shopping', 'social']);
  });
  it('sorts the largest company first', () => {
    const s = parseSite({ site: 'a.example', companies: [{ company: 'Small', share: .1 }, { company: 'Big', share: .9 }] })!;
    expect(s.companies.map((c) => c.company)).toEqual(['Big', 'Small']);
  });
  it('drops what does not fit and keeps the rest', () => {
    const s = parseSite({ site: 'a.example', companies: [null, { share: 1 }, { company: 7 }, { company: 'Ok', share: 'lots', categories: 'ads', collects: [{ signal: 5 }, 'cookie'], servers: [{}, { region: 'Nowhere' }, { countryName: 'Singapore' }] }] })!;
    expect(s.companies).toEqual([{ company: 'Ok', share: 0, categories: [], collects: [], servers: [{ countryName: 'Singapore' }] }]);
  });
  it('is null for a file with no site, no company, or no shape at all', () => {
    for (const v of [null, 'x', [], {}, { site: 'a.example' }, { site: 'a.example', companies: [] }, { site: '../a', companies: [{ company: 'Ok' }] }, '<!doctype html>']) expect(parseSite(v)).toBeNull();
    expect(parseMeta({ categories: {} })).toBeNull();
    expect(parseMeta({ line: '' })).toBeNull();
    expect(parseTop({ news: { site: 'a.example', companies: [] } })).toBeNull();
    expect(parseSites({})).toBeNull();
    expect(parseSites(['ok.example', '../no', 5])).toEqual(['ok.example']);
  });

  it('says what a company collects only in the words of _meta.json', () => {
    const site = parseSite(fixture('ne/news.example.json'))!;
    const [adco, , , , , tagco] = site.companies;
    expect(collects(adco, meta)).toEqual(['A cookie, set or sent back.', "The address of the page you're on."]);
    expect(collects(tagco, meta)).toEqual([]);
    expect(collects({ ...adco, collects: ['telepathy'] }, meta)).toEqual([]);
    expect(category(adco, meta)).toBe('Ads');
    expect(category({ ...adco, categories: ['mystery'] }, meta)).toBeNull();
  });

  it('finds a label only when the snapshot holds it, not for a name every object has', () => {
    const [adco] = parseSite(fixture('ne/news.example.json'))!.companies;
    for (const k of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      expect(collects({ ...adco, collects: [k] }, meta)).toEqual([]);
      expect(category({ ...adco, categories: [k] }, meta)).toBeNull();
    }
  });
});

describe('view', () => {
  it('caps the scene at 8 places and never repeats one', () => {
    for (const n of [0, 1, 3, 5, 8, 30]) {
      const s = slots(n);
      expect(s).toHaveLength(Math.min(n, MAX_NODES));
      expect(new Set(s.map((p) => `${p.x},${p.y}`)).size).toBe(s.length);
    }
  });
  it('names a server place only from what the snapshot holds', () => {
    expect(place({ city: 'Ashburn', region: 'Virginia', country: 'US', countryName: 'United States' })).toBe('Ashburn, Virginia');
    expect(place({ city: 'Paris', countryName: 'France' })).toBe('Paris, France');
    expect(place({ country: 'SG', countryName: 'Singapore' })).toBe('Singapore');
    expect(place({ region: 'Virginia', countryName: 'United States' })).toBe('United States');
    expect(place(undefined)).toBeNull();
  });
  it('rounds a share to a whole percent', () => {
    expect(percent(.9)).toBe('90%'); expect(percent(.004)).toBe('under 1%'); expect(percent(1)).toBe('100%');
  });
});
