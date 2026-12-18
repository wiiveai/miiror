export interface Battery { level: number; charging: boolean }

/** Chrome hands this to any page that asks. Other browsers took it away. */
export async function readBattery(nav: { getBattery?: () => Promise<Battery> }): Promise<Battery | null> {
  try {
    if (!nav.getBattery) return null;
    const b = await nav.getBattery();
    return typeof b.level === 'number' ? { level: b.level, charging: !!b.charging } : null;
  } catch { return null; }
}
