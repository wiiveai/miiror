import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import fixture from '../fixtures/readout.json';
import { generate } from '../scripts/gen-readout-types.ts';
import { parseReadout } from '../src/readout/parse';
import type { Readout } from '../src/readout/types.gen';
import { employer } from '../src/sections/ctx';
import { handshakeLine } from '../src/sections/s01';
import { vpnLine } from '../src/sections/s02';
import { buildSays } from '../src/sections/s03';
import type { Signals } from '../src/signals';

const signals: Signals = {
  tz: 'America/Chicago', city: 'Chicago', langs: ['en-US', 'en'], os: 'macOS', browser: 'Chrome 131', screen: '1440 × 900 at 2×',
  hdr: false, p3: true, cores: 8, mem: 8, gpu: 'Apple M2', fonts: ['Menlo'], canvas: '1A2B3C4D', touch: false, gpc: false, ref: null,
  benchMs: 12, age: 2, id: '4C72·235A·1172', seed: 1, voices: 0, battery: null, at: {},
};

describe('readout types', () => {
  it('are generated from contract/readout.schema.json and in step with it', async () => {
    const onDisk = readFileSync(new URL('../src/readout/types.gen.ts', import.meta.url), 'utf8');
    expect(onDisk).toBe(await generate());
  });
});

describe('parseReadout', () => {
  it('passes the dev fixture through untouched, so the fixture fits the contract', () => {
    expect(parseReadout(fixture)).toEqual(fixture);
  });
  it('accepts the smallest readout', () => expect(parseReadout({ v: 1, ms: 2 })).toEqual({ v: 1, ms: 2 }));
  it('rejects anything that is not a version 1 readout', () => {
    expect(parseReadout(null)).toBeNull();
    expect(parseReadout('<html>')).toBeNull();
    expect(parseReadout({ v: 2, ms: 1 })).toBeNull();
    expect(parseReadout({ v: 1 })).toBeNull();
  });
  it('drops fields of the wrong type, fields off the contract, and empty strings', () => {
    const out = parseReadout({
      v: 1, ms: 1, ip: { masked: 42, version: 5 }, geo: 'Dallas', network: { owner: '', kind: 'spy', asn: 1.5 },
      tls: { match: 'yes', ja4: 't13d' }, headers: { languages: ['en', 7] }, logTtlHours: '24', extra: { a: 1 },
    });
    expect(out).toEqual({ v: 1, ms: 1, ip: {}, network: {}, tls: { ja4: 't13d' }, headers: { languages: ['en'] } });
  });
});

describe('rows that need the edge', () => {
  const full = fixture as Readout;
  it('show the handshake only when the edge compared it', () => {
    expect(handshakeLine(full.tls)).toBe('says Chrome 131, and the handshake agrees');
    expect(handshakeLine({ claimed: 'Chrome 131', real: 'curl', match: false })).toBe('says Chrome 131, but the handshake looks like curl');
    expect(handshakeLine({ claimed: 'Chrome 131' })).toBeNull();
    expect(handshakeLine({ claimed: 'Chrome 131', match: false })).toBeNull();
    expect(handshakeLine(undefined)).toBeNull();
  });
  it('name the network owner only for a company or a university', () => {
    expect(employer(full)).toBe('Example Corp');
    expect(employer({ v: 1, ms: 1, network: { owner: 'Example Fibre', kind: 'isp' } })).toBeNull();
    expect(employer({ v: 1, ms: 1, network: { owner: 'Example Fibre' } })).toBeNull();
    expect(employer(null)).toBeNull();
  });
  it('hide the employer and DNS reveals with no readout', () => {
    const keys = (readout: Readout | null, dns?: string | null) => buildSays({ signals: { ...signals, battery: { level: .5, charging: false } }, readout }, dns).map((s) => s[0]);
    expect(keys(full, 'Example DNS').slice(0, 2)).toEqual(['network owner', 'DNS provider']);
    expect(keys(full)).not.toContain('DNS provider');
    expect(keys({ v: 1, ms: 1, dns: { provider: 'Example DNS' } }), 'a provider in the readout itself is not the lookup').not.toContain('DNS provider');
    expect(keys(null)).not.toContain('network owner');
    expect(keys(null)).not.toContain('DNS provider');
    expect(keys({ v: 1, ms: 1 })[0]).toBe('incognito');
  });
  it('escape what the edge sends before it goes into the page', () => {
    const says = buildSays({ signals, readout: { v: 1, ms: 1 } }, '<img src=x>');
    expect(says[0][1]).toBe('&lt;img src=x&gt; sees every site you visit.');
  });
  it('name the dataset behind the DNS provider, when the readout names one', () => {
    const how = (readout: Readout) => buildSays({ signals, readout }, 'Example DNS').find((s) => s[0] === 'DNS provider')?.[2];
    expect(how({ v: 1, ms: 1, geo: { source: 'Example <DB> 2026-12' } })).toContain('We name its network from Example &lt;DB&gt; 2026-12.');
    expect(how({ v: 1, ms: 1 })).not.toContain('We name its network');
  });
  it('label the age as a guess', () => {
    expect(buildSays({ signals, readout: null }).find((s) => s[0] === 'speed test')?.[3]).toBe('A GUESS');
  });
  it('word the VPN check from what is known', () => {
    expect(vpnLine('Chicago', full)).toBe('Your clock says Chicago. Your network says Dallas, United States. Sites set the two against each other, and a mismatch means a VPN.');
    expect(vpnLine('Chicago', { v: 1, ms: 1, anonymizer: { vpn: true } })).toBe('Your network address belongs to a VPN. Your clock still says Chicago.');
    expect(vpnLine('Chicago', null)).toBe('Your clock says Chicago. Sites set that against where your network says you are, and a mismatch means a VPN.');
  });
});
