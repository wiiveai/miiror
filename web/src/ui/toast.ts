import { $ } from '../dom';

export type Toast = (msg: string) => void;

export function createToast(): Toast {
  const t = $('#toast');
  let timer: ReturnType<typeof setTimeout> | undefined;
  return (msg) => {
    t.textContent = msg; t.classList.add('on');
    clearTimeout(timer); timer = setTimeout(() => t.classList.remove('on'), 5200);
  };
}
