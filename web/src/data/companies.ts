/**
 * Companies whose code runs on a large share of the web, with where each keeps a big data centre.
 * x and y place each one around the visitor in the section 05 scene.
 * The tracker snapshot job will replace this list with DuckDuckGo's Tracker Radar.
 */
export interface Company { n: string; c: string; x: number; y: number; what: string }

export const COMPANIES: readonly Company[] = [
  { n: 'Google', c: 'Council Bluffs, Iowa', x: -.92, y: .62, what: 'Ads, analytics. Pages you read, searches, purchases.' },
  { n: 'Meta', c: 'Prineville, Oregon', x: -.2, y: .98, what: 'Ads, social. Pages you read, tied to your account.' },
  { n: 'Amazon', c: 'Ashburn, Virginia', x: .72, y: .78, what: 'Ads, shopping. Products you looked at.' },
  { n: 'Microsoft Clarity', c: 'Quincy, Washington', x: 1.04, y: .08, what: 'Session replay. Your mouse, scrolls and clicks.' },
  { n: 'Criteo', c: 'Paris', x: .78, y: -.7, what: 'Ad retargeting. Products you left in a cart.' },
  { n: 'The Trade Desk', c: 'Ashburn, Virginia', x: .02, y: -1.0, what: 'Ad auctions. A bid on you, page by page.' },
  { n: 'Taboola', c: 'Amsterdam', x: -.82, y: -.72, what: 'Content ads. What you read and for how long.' },
  { n: 'TikTok', c: 'Singapore', x: -1.1, y: -.06, what: 'Ads, social. Pages you read, tied to your account.' },
];
