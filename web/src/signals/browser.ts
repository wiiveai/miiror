import type { UaData } from './os';

export function readBrowser(ua: string, uad?: UaData): string {
  const b = uad?.brands?.find((x) => !/Not|Chromium/i.test(x.brand));
  if (b) return `${b.brand.replace('Google ', '')} ${b.version}`;
  const m = /(Firefox|Edg|Chrome|Version)\/(\d+)/.exec(ua);
  return m ? `${m[1] === 'Version' ? 'Safari' : m[1]} ${m[2]}` : 'your browser';
}
