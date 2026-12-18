import schema from '../../../contract/readout.schema.json';
import type { Readout } from './types.gen';

interface Node {
  type?: string;
  const?: unknown;
  enum?: readonly unknown[];
  properties?: Record<string, Node>;
  required?: readonly string[];
  items?: Node;
}

const DROP = Symbol('drop');

/** Keep a value only when it matches its schema node. Anything else is dropped, so its row stays hidden. */
function keep(value: unknown, node: Node): unknown {
  if ('const' in node) return value === node.const ? value : DROP;
  if (node.enum) return node.enum.includes(value) ? value : DROP;
  switch (node.type) {
    case 'string': return typeof value === 'string' && value !== '' ? value : DROP;
    case 'number': return typeof value === 'number' && Number.isFinite(value) ? value : DROP;
    case 'integer': return typeof value === 'number' && Number.isInteger(value) ? value : DROP;
    case 'boolean': return typeof value === 'boolean' ? value : DROP;
    case 'array': {
      if (!Array.isArray(value) || !node.items) return DROP;
      const items = node.items;
      return value.map((v) => keep(v, items)).filter((v) => v !== DROP);
    }
    case 'object': {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) return DROP;
      const out: Record<string, unknown> = {};
      for (const [key, child] of Object.entries(node.properties ?? {})) {
        const v = keep((value as Record<string, unknown>)[key], child);
        if (v !== DROP) out[key] = v;
      }
      for (const key of node.required ?? []) if (!(key in out)) return DROP;
      return out;
    }
    default: return DROP;
  }
}

/** Check an /api/readout body against contract/readout.schema.json. Null when it isn't a readout at all. */
export function parseReadout(body: unknown): Readout | null {
  const out = keep(body, schema as Node);
  return out === DROP ? null : (out as Readout);
}
