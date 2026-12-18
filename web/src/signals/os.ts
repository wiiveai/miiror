export interface UaData { platform?: string; brands?: readonly { brand: string; version: string }[] }

export function readOs(ua: string, uad?: UaData): string {
  if (uad?.platform) return uad.platform;
  if (/iPhone|iPad/.test(ua)) return 'iOS';
  if (/Mac/.test(ua)) return 'macOS';
  if (/Win/.test(ua)) return 'Windows';
  if (/Android/.test(ua)) return 'Android';
  return 'Linux';
}
