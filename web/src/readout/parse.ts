import schema from '../../../contract/readout.schema.json';
import { sane } from './sane';
import type { Readout } from './types.gen';

interface Node {
  type?: string;
  const?: unknown;
  enum?: readonly unknown[];
  properties?: Record<string, Node>;
  required?: readonly string[];
  items?: Node;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
  pattern?: string;
  not?: { required?: readonly string[] };
}

/** The contract's own limits on a number: a count below its minimum is as wrong as a count that's a string. */
const inRange = (v: number, n: Node): boolean =>
  !(n.minimum !== undefined && v < n.minimum) && !(n.maximum !== undefined && v > n.maximum) &&
  !(n.exclusiveMinimum !== undefined && v <= n.exclusiveMinimum) && !(n.exclusiveMaximum !== undefined && v >= n.exclusiveMaximum);

const DROP = Symbol('drop');

/** Keep a value only when it matches its schema node. Anything else is dropped, so its row stays hidden. */
function keep(value: unknown, node: Node): unknown {
  if ('const' in node) return value === node.const ? value : DROP;
  if (node.enum) return node.enum.includes(value) ? value : DROP;
  switch (node.type) {
    case 'string': return typeof value === 'string' && value !== '' && (!node.pattern || new RegExp(node.pattern).test(value)) ? value : DROP;
    case 'number': return typeof value === 'number' && Number.isFinite(value) && inRange(value, node) ? value : DROP;
    case 'integer': return typeof value === 'number' && Number.isInteger(value) && inRange(value, node) ? value : DROP;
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
        if (!Object.hasOwn(value, key)) continue;
        const v = keep((value as Record<string, unknown>)[key], child);
        if (v !== DROP) out[key] = v;
      }
      for (const key of node.required ?? []) if (!(key in out)) return DROP;
      const banned = node.not?.required;
      if (banned?.length && banned.every((key) => key in out)) return DROP;
      return out;
    }
    default: return DROP;
  }
}

/** Check an /api/readout body against contract/readout.schema.json. Null when it isn't a readout at all. */
export function parseReadout(body: unknown): Readout | null {
  const out = keep(body, schema as Node);
  return out === DROP ? null : sane(out as Readout);
}
