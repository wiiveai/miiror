export function readHardware(nav: { hardwareConcurrency?: number; deviceMemory?: number }): { cores: number | null; mem: number | null } {
  return { cores: nav.hardwareConcurrency || null, mem: nav.deviceMemory || null };
}
