/**
 * What a share carries besides the image. Both are constants: the link is the home page with the one
 * fixed query `from=share`, which lets a visit that came from a share be counted. It has no fragment and
 * no path, and nothing about the visitor can ride along in it.
 */
export const SHARE_URL = 'https://miiror.com/?from=share';
export const SHARE_TEXT = `Trackable without a single cookie. ${SHARE_URL}`;
export const SHARE_FILE = 'miiror.png';

type Sharer = Pick<Navigator, 'share'> & { canShare?: Navigator['canShare'] };

/** With the image where the share sheet takes files, with the link where it doesn't or there's no image. */
export function shareData(nav: Partial<Sharer>, image: File | null): ShareData | null {
  if (typeof nav.share !== 'function') return null;
  if (image && nav.canShare?.({ files: [image] })) return { text: SHARE_TEXT, files: [image] };
  return { title: 'miiror', text: 'Trackable without a single cookie.', url: SHARE_URL };
}
