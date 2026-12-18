import { $ } from '../dom';
import { mountMeta } from '../meta';
import type { Section } from './ctx';

/** 08 Go deeper. Path 1 reads a Meta export in a worker, in this tab. See src/meta. */
export function s08(): Section {
  const meta = mountMeta($('#drop'));
  return { enter: meta.warm, wipe: meta.wipe };
}
