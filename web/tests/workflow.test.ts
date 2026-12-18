import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Third-party GitHub Actions are blocked in this org. web.yml uses GitHub's own, each pinned to a full commit SHA.

const yml = readFileSync(new URL('../../.github/workflows/web.yml', import.meta.url), 'utf8');
const uses = [...yml.matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)].map((m) => m[1]);
const runs = [...yml.matchAll(/^\s*(?:-\s*)?run:\s*(.+)$/gm)].map((m) => m[1]);

describe('.github/workflows/web.yml', () => {
  it("uses only GitHub's own actions, each pinned to a 40-character commit", () => {
    expect(uses.length).toBeGreaterThanOrEqual(2);
    for (const u of uses) expect(u).toMatch(/^actions\/[a-z-]+@[0-9a-f]{40}$/);
    // Every way YAML can spell the key is counted: quoted, in a flow mapping, with a space before the colon.
    const bare = yml.replace(/#.*$/gm, '');
    expect(bare.match(/\buses\b/g)).toHaveLength(uses.length);
    expect(bare).not.toMatch(/docker:\/\/|\.\/\.github\/actions/);
  });
  it('gets pnpm through corepack', () => {
    expect(runs).toContain('corepack enable pnpm');
    expect(yml).not.toMatch(/pnpm\/action-setup|npm i(nstall)? -g pnpm|npx pnpm/);
  });
  it('runs typecheck, vitest, build and the Playwright suite, in that order', () => {
    const steps = ['typecheck', 'test', 'build', 'test:e2e'].map((s) => runs.indexOf(`pnpm --filter @miiror/web ${s}`));
    expect(steps.every((i) => i >= 0)).toBe(true);
    expect([...steps].sort((a, b) => a - b)).toEqual(steps);
    expect(runs).toContain('pnpm install --frozen-lockfile');
  });
  it('runs on pull requests that touch web/ or contract/', () => {
    const pr = yml.slice(yml.indexOf('pull_request:'), yml.indexOf('push:'));
    for (const path of ['web/**', 'contract/**', 'edge/server/server.go', '.github/workflows/web.yml']) expect(pr).toContain(`- ${path}\n`);
  });
  it('asks for no more than read access and keeps no credentials', () => {
    expect(yml).toMatch(/^permissions:\n  contents: read$/m);
    expect(yml).toMatch(/persist-credentials: false/);
    expect(yml).not.toMatch(/secrets\.|id-token|pull_request_target/);
  });
});
