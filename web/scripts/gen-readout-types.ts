// Writes src/readout/types.gen.ts from contract/readout.schema.json.
// A test fails when the two drift, so run this after the contract changes.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { compile } from 'json-schema-to-typescript';

const path = (p: string): string => fileURLToPath(new URL(p, import.meta.url));

export async function generate(): Promise<string> {
  const schema = JSON.parse(readFileSync(path('../../contract/readout.schema.json'), 'utf8'));
  return compile(schema, 'Readout', {
    bannerComment: '/* Generated from contract/readout.schema.json by scripts/gen-readout-types.ts. Do not edit. */',
    additionalProperties: false,
    style: { singleQuote: true },
  });
}

if (process.argv[1] === path('./gen-readout-types.ts')) {
  writeFileSync(path('../src/readout/types.gen.ts'), await generate());
}
