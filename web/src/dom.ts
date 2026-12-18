export const $ = <T extends Element = HTMLElement>(sel: string, root: ParentNode = document): T => {
  const node = root.querySelector<T>(sel);
  if (!node) throw new Error(`miiror: missing ${sel}`);
  return node;
};
export const $$ = <T extends Element = HTMLElement>(sel: string, root: ParentNode = document): T[] => [...root.querySelectorAll<T>(sel)];

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, html?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html != null) e.innerHTML = html;
  return e;
}

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
export const esc = (s: unknown): string => String(s).replace(/[&<>"]/g, (c) => ESC[c]);

export const reducedMotion = (): boolean => matchMedia('(prefers-reduced-motion: reduce)').matches;
