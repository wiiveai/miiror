import { hex } from '../signals/hash';

/** One input to the device ID, as the table in section 04 shows it. */
export interface Component {
  key: string;
  /** What the visitor sees. */
  shown: string;
  /** What gets hashed. Null when the signal is missing, blocked or noisy: then it's left out. */
  hashed: string | null;
}

export interface IdParts {
  ja4: string | null;
  tcpOs: string | null;
  gpu: string | null;
  fonts: readonly string[];
  fontsTried: number;
  canvas: string | null;
  canvasNoisy: boolean;
  audio: string | null;
  audioNoisy: boolean;
  voices: readonly string[];
  cores: number | null;
  mem: number | null;
}

const NOISE = 'noise added by your browser, left out';

/**
 * The 8 things the device ID is made of, in hashing order. A row with nothing to show and nothing to
 * hash is dropped: the 2 the edge reads (with no edge), voices (none installed), cores (not reported).
 */
export function components(p: IdParts): Component[] {
  const hw = p.cores ? `${p.cores} cores` + (p.mem ? `, ${p.mem} GB class` : '') : null;
  const rows: (Component | null)[] = [
    p.ja4 ? { key: 'handshake signature', shown: p.ja4, hashed: p.ja4 } : null,
    p.tcpOs ? { key: 'system, from your packets', shown: p.tcpOs, hashed: p.tcpOs } : null,
    { key: 'graphics chip', shown: p.gpu || 'not reported by your browser', hashed: p.gpu },
    { key: 'fonts found', shown: `${p.fonts.length} of ${p.fontsTried}`, hashed: p.fonts.join(',') },
    { key: 'drawing signature', shown: p.canvasNoisy ? NOISE : p.canvas || 'blocked', hashed: p.canvasNoisy ? null : p.canvas },
    { key: 'audio signature', shown: p.audioNoisy ? NOISE : p.audio || 'blocked', hashed: p.audioNoisy ? null : p.audio },
    p.voices.length ? { key: 'voices installed', shown: String(p.voices.length), hashed: p.voices.join(',') } : null,
    hw ? { key: 'processor and memory', shown: hw, hashed: `${p.cores}/${p.mem ?? ''}` } : null,
  ];
  return rows.filter((r): r is Component => !!r);
}

/** The ID the browser rebuilds on every load. It's computed here and never stored or sent. */
export function hashId(rows: readonly Component[]): string {
  const h = hex(rows.map((r) => `${r.key}=${r.hashed ?? ''}`).join('|'), 12, 3);
  return `${h.slice(0, 4)}·${h.slice(4, 8)}·${h.slice(8)}`;
}
