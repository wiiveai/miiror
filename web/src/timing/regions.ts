/**
 * The 9 Cloud Run regions that answer GET /t, made in infra/run.tf. A test fails if the two lists drift.
 * lat and lon are the town Google names for the region, not the building: narrow.ts adds slack for that.
 * `mapped` is false where Cloud Run can't put a miiror.com name on the service yet. Those 2 aren't asked.
 */
export interface Region {
  id: string;
  /** What the page calls it. */
  name: string;
  lat: number;
  lon: number;
  mapped: boolean;
}

export const REGIONS: Region[] = [
  { id: 'us-west1', name: 'Oregon', lat: 45.59, lon: -121.18, mapped: true },
  { id: 'us-central1', name: 'Iowa', lat: 41.26, lon: -95.86, mapped: true },
  { id: 'us-east4', name: 'Virginia', lat: 39.04, lon: -77.49, mapped: true },
  { id: 'europe-west1', name: 'Belgium', lat: 50.47, lon: 3.87, mapped: true },
  { id: 'europe-north1', name: 'Finland', lat: 60.57, lon: 27.19, mapped: true },
  { id: 'asia-northeast1', name: 'Tokyo', lat: 35.69, lon: 139.69, mapped: true },
  { id: 'asia-southeast1', name: 'Singapore', lat: 1.35, lon: 103.7, mapped: true },
  { id: 'southamerica-east1', name: 'São Paulo', lat: -23.53, lon: -46.79, mapped: false },
  { id: 'australia-southeast1', name: 'Sydney', lat: -33.87, lon: 151.21, mapped: false },
];

/** On miiror.com each region has its own name. Anywhere else (dev, preview) the page asks its own server, which stands in. */
export function timingUrl(region: Region, hostname: string): string {
  return hostname === 'miiror.com' ? 'https://t-' + region.id + '.miiror.com/t' : '/t/' + region.id;
}
