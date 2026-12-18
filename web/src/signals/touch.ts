export const readTouch = (nav: { maxTouchPoints?: number }): boolean => (nav.maxTouchPoints ?? 0) > 0;
