/** "N permissions asked" in section 01. It starts at 0 and counts every time the page makes the browser ask. */
export function asked(): void {
  const n = document.querySelector('#permN');
  if (n) n.textContent = String(Number(n.textContent) + 1);
}
