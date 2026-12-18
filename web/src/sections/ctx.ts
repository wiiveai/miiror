import type { Particles } from '../particles';
import type { Readout } from '../readout/types.gen';
import type { Recorder } from '../replay/recorder';
import type { Signals } from '../signals';
import type { Hud } from '../ui/hud';
import type { Toast } from '../ui/toast';

/** What every section is handed. `readout` is null when there's no edge, and every row that needs it stays hidden. */
export interface Ctx {
  signals: Signals;
  readout: Readout | null;
  /** Milliseconds after navigation start when the readout arrived. */
  readoutAt: number;
  particles: Particles;
  hud: Hud;
  toast: Toast;
  recorder: Recorder;
  secs: HTMLElement[];
  /** Seconds spent in each section, by name. */
  dwell: Record<string, number>;
}

export interface Section {
  /** Runs once, the first time the section reaches the middle of the screen. */
  enter?(): void;
  wipe?(): void;
}

/** The network owner is shown by name only when it's a company or a university. On the page, never in a share, a URL or a log line. */
export function employer(readout: Readout | null): string | null {
  const n = readout?.network;
  return n?.owner && (n.kind === 'company' || n.kind === 'university') ? n.owner : null;
}
