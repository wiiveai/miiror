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
     * Dataset name and date, shown on the page: the credit the dataset's licence asks for. Sent whenever geo or network holds data from the dataset, so geo can be source and sourceUrl alone. The same line credits route.hops[].owner and city and dns.provider.
     */
    source?: string;
    /**
     * Optional. Where the dataset's licence says the source line must link. The page prints source as a link to it.
     */
    sourceUrl?: string;
  };
  network?: {
    asn?: number;
    /**
     * Sent only when kind is company or university. Page only: never in a share, a URL or a log line.
     */
    owner?: string;
    kind?: 'isp' | 'company' | 'university' | 'hosting' | 'mobile' | 'unknown';
    rdns?: string;
  };
  /**
   * tor is true or false while the edge holds a Tor exit list 8 days old or less, and left out otherwise. vpn, proxy and datacenter are sent only when true: the address is on a published list no more than 45 days old. Left out means not on a list or no list, never not a VPN. No flag is false by default.
   */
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
    /**
     * Operating system family the SYN packet matches, p0f style: Windows, Linux, Android, macOS, iOS, or "macOS or iOS" when the packet can't split the two (every current release). Left out when no signature fits. A match on a signature, not proof: the page labels it a guess.
     */
    os?: string;
    /**
     * Routers between the visitor and the edge: a guess at the TTL their packet started with (64, 128 or 255) minus the TTL it arrived with. The page labels it a guess.
     */
    hops?: number;
    /**
     * Round-trip time of the TCP handshake, in milliseconds.
     */
    rttMs?: number;
    /**
     * Rough, from round-trip time: rttMs * 67 (light in fibre, one way, over a route 1.5 times the straight line), to 2 significant figures. Approximate: it runs high on slow access links and is never a position. The page labels it approximate.
     */
    distanceKm?: number;
  };
  dns?: {
    /**
     * One-time label, random per readout. The page fetches https://<token>.d.miiror.com/x, then GET /api/dns/<token>. Left out when the edge runs no DNS.
     */
    token?: string;
    /**
     * Who runs the resolver, from its network number: Cloudflare, Google, Quad9, OpenDNS, NextDNS, or the network owner's name (the ISP). Not in the readout: returned by GET /api/dns/<token> once the lookup has arrived, and left out when the network is unknown.
     */
    provider?: string;
    /**
     * The resolver's address, masked like ip.masked. Not in the readout: returned by GET /api/dns/<token>, which answers 204 until the lookup arrives.
     */
    resolverMasked?: string;
  };
  /**
   * Not in /api/readout. GET /api/trace returns { v, ms, route }: the hops from the edge to the address the request came from. It takes no parameter. It answers within 4 s with the hops it has, and 429 with Retry-After after 1 trace per address per 10 minutes or while 20 traces are running.
   */
  route?: {
    /**
     * True when the visitor's own address answered. False when the trace ran out of time or the address stays silent.
     */
    reached?: boolean;
    /**
     * Nearest the edge first. A router that did not answer is left out, so n can skip. The last hop is always the visitor.
     */
    hops?: {
      /**
       * Hops from the edge. Missing on the last hop when reached is false.
       */
      n?: number;
      /**
       * The router's address, masked like ip.masked. Never present on the last hop.
       */
      addrMasked?: string;
      /**
       * Network owner from edge/geo. Left out when unknown.
       */
      owner?: string;
      /**
       * City from edge/geo. Left out when unknown.
       */
      city?: string;
      /**
       * Round trip from the edge to this hop, in milliseconds.
       */
      rttMs?: number;
      /**
       * Only on the last hop: the visitor. It has no address, owner or city.
       */
      you?: true;
    }[];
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
  /**
   * For the opt-in rarity count. Nothing is sent unless the visitor presses the button. Then the page sends POST /api/rarity with the JSON body {"salt", "hash"}, where hash is the lowercase hex SHA-256 of salt + ":" + the fingerprint hash, computed in the browser. The edge answers {"same", "total"}: how many times that hash was sent and how many hashes were sent in all since the salt last rotated. It stores those counts and nothing else. 409 means the salt rotated: fetch the readout again.
   */
  rarity?: {
    /**
     * Public and the same for every visitor. Replaced every rotatesDays days, when every stored count is deleted.
     */
    salt: string;
    /**
     * How many days one salt lives. The page prints this number next to the button.
     */
    rotatesDays: number;
  };
}
