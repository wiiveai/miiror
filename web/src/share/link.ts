/**
 * What a share carries besides the image. Both are constants: the link is the bare home page,
 * with no query, no fragment and no path, so nothing about the visitor can ride along in it.
 */
export const SHARE_URL = 'https://miiror.com/';
export const SHARE_TEXT = 'Trackable without a single cookie. miiror.com';
export const SHARE_FILE = 'miiror.png';

type Sharer = Pick<Navigator, 'share'> & { canShare?: Navigator['canShare'] };

/** With the image where the share sheet takes files, with the link where it doesn't or there's no image. */
export function shareData(nav: Partial<Sharer>, image: File | null): ShareData | null {
  if (typeof nav.share !== 'function') return null;
  if (image && nav.canShare?.({ files: [image] })) return { files: [image], text: SHARE_TEXT };
  return { title: 'miiror', text: 'Trackable without a single cookie.', url: SHARE_URL };
}
