import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export const readJson = async f => JSON.parse(await readFile(f, 'utf8'));

export async function writeJson(file, value) {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(value) + '\n');
}

/** Every site file under the output directory, as paths relative to it. Skips the _ files. */
export async function siteFiles(dir) {
  const out = [];
  for (const d of await readdir(dir, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    for (const f of await readdir(join(dir, d.name))) if (f.endsWith('.json')) out.push(join(d.name, f));
  }
  return out.sort();
}

export function args(argv, defaults) {
  const o = { ...defaults };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i].replace(/^--/, '');
    if (!argv[i].startsWith('--') || !(k in o)) throw new Error(`unknown option ${argv[i]}`);
    o[k] = typeof o[k] === 'boolean' ? true : argv[++i];
  }
  return o;
}
