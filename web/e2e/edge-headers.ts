import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * The Content-Security-Policy the edge sends, read out of edge/server/server.go.
 * It's parsed from the Go source, never copied, so the e2e run can't pass against a policy the edge doesn't send.
 */
export function edgeCsp(): string {
  const go = readFileSync(fileURLToPath(new URL('../../edge/server/server.go', import.meta.url)), 'utf8');
  const decl = /^const csp = ((?:"(?:[^"\\\n])*"(?:\s*\+\s*)?)+)$/m.exec(go);
  if (!decl) throw new Error('miiror: no `const csp = "..."` in edge/server/server.go');
  const policy = [...decl[1].matchAll(/"([^"\\\n]*)"/g)].map((m) => m[1]).join('');
  if (!policy.includes("default-src 'self'")) throw new Error(`miiror: that doesn't look like the policy: ${policy}`);
  return policy;
}

/**
 * What the edge sends with the DNS server on and no timing hosts: csp plus the one directive that names the one-time names.
 * edge/server/timing.go builds it the same way (Config.policy), and its Go tests pin the string for miiror.com.
 */
export function servedCsp(zone = 'localhost'): string {
  return `${edgeCsp()}; connect-src 'self' https://*.d.${zone}`;
}

/** The headers server.go's Handler sets on every response. HSTS is left out: this server speaks plain HTTP on localhost. */
export function edgeHeaders(): Record<string, string> {
  return {
    'Content-Security-Policy': servedCsp(),
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  };
}
