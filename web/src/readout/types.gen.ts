/* Generated from contract/readout.schema.json by scripts/gen-readout-types.ts. Do not edit. */

/**
 * The one JSON response the edge returns per visit at GET /api/readout. Every field except v and ms is optional: a signal the edge could not read is left out, never guessed.
 */
export interface Readout {
  v: 1;
  /**
   * Milliseconds the edge spent building this readout.
   */
  ms: number;
  ip?: {
    /**
     * Address with the last octet (v4) or last 80 bits (v6) masked.
     */
    masked?: string;
    version?: 4 | 6;
  };
  geo?: {
    city?: string;
    region?: string;
    country?: string;
    lat?: number;
    lon?: number;
    /**
     * The database's own accuracy radius.
     */
    radiusKm?: number;
    /**
     * Dataset name and date, shown on the page.
     */
    source?: string;
  };
  network?: {
    asn?: number;
    owner?: string;
    kind?: 'isp' | 'company' | 'university' | 'hosting' | 'mobile' | 'unknown';
    rdns?: string;
  };
  anonymizer?: {
    vpn?: boolean;
    proxy?: boolean;
    tor?: boolean;
    datacenter?: boolean;
  };
  tls?: {
    ja4?: string;
    library?: string;
    /**
     * Browser named by the User-Agent header.
     */
    claimed?: string;
    /**
     * Browser family the handshake matches.
     */
    real?: string;
    match?: boolean;
  };
  h2?: {
    fingerprint?: string;
  };
  tcp?: {
    os?: string;
    hops?: number;
    rttMs?: number;
    /**
     * Rough, from round-trip time. The page labels it approximate.
     */
    distanceKm?: number;
  };
  dns?: {
    /**
     * One-time label. The page fetches https://<token>.d.miiror.com/x, then GET /api/dns/<token>.
     */
    token?: string;
    provider?: string;
    resolverMasked?: string;
  };
  headers?: {
    languages?: string[];
    referrerHost?: string;
    gpc?: boolean;
    platform?: string;
    model?: string;
    browser?: string;
  };
  /**
   * How long the edge keeps request logs. The footer prints this number.
   */
  logTtlHours?: number;
}
