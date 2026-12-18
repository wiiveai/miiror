export type InApp = 'instagram' | 'tiktok' | 'facebook' | 'x';

// Each app names itself in the user agent of its own browser. Instagram is checked first: on some phones it also carries Facebook's tokens.
const APPS: [InApp, RegExp][] = [
  ['instagram', /\bInstagram\b/],
  ['tiktok', /musical_ly|BytedanceWebview|\bTikTok\b|\btrill_/i],
  ['facebook', /\bFBAN\/|\bFBAV\/|\bFB_IAB\/|\bFBIOS\b/],
  ['x', /\bTwitter/],
];

/**
 * Which app's built-in browser this is, or null. These browsers can't download a file and mostly can't open
 * a share sheet, so the card becomes an image to press and hold. The answer picks a layout and goes nowhere.
 */
export function inAppBrowser(ua: string): InApp | null {
  return APPS.find(([, re]) => re.test(ua))?.[0] ?? null;
}
