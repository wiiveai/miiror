// Builds the page and the edge, makes a throwaway certificate for miiror.com and *.miiror.com, and leaves everything in .edge-run/.
// The Playwright config then runs ./.edge-run/edge, so the suite talks to the real binary.
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const web = fileURLToPath(new URL('..', import.meta.url));
const run = `${web}.edge-run`;
const sh = (cmd: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = process.env): void => {
  const r = spawnSync(cmd, args, { cwd, env, stdio: 'inherit' });
  if (r.status !== 0) throw new Error(`miiror: ${cmd} ${args.join(' ')} failed`);
};

rmSync(run, { recursive: true, force: true });
mkdirSync(run, { recursive: true });

sh('pnpm', ['exec', 'vite', 'build'], web);
sh('go', ['build', '-trimpath', '-o', `${run}/edge`, '.'], `${web}../edge`, { ...process.env, CGO_ENABLED: '0' });

writeFileSync(`${run}/cert.conf`, [
  '[req]', 'distinguished_name=dn', 'x509_extensions=ext', 'prompt=no',
  '[dn]', 'CN=miiror.com',
  '[ext]', 'subjectAltName=DNS:miiror.com,DNS:*.miiror.com,DNS:*.d.miiror.com',
].join('\n'));
sh('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '2',
  '-keyout', `${run}/key.pem`, '-out', `${run}/cert.pem`, '-config', `${run}/cert.conf`], web);
