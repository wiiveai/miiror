/**
 * Ad blockers hide any element that's named like an ad. This puts one empty box on the page with those
 * names and looks at whether it got hidden. No request is made, so a blocker that only filters the
 * network doesn't show, and the page never says "you don't block ads".
 */
export function detectAdBlock(doc: Document, waitMs = 600): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const bait = doc.createElement('div');
      bait.className = 'adsbox ad-banner ad-placement pub_300x250 text-ad';
      bait.setAttribute('aria-hidden', 'true');
      bait.style.cssText = 'position:absolute;left:-999px;top:-999px;width:10px;height:10px';
      doc.body.append(bait);
      setTimeout(() => {
        const cs = doc.defaultView?.getComputedStyle(bait);
        const hidden = !bait.offsetHeight || cs?.display === 'none' || cs?.visibility === 'hidden';
        bait.remove();
        resolve(hidden);
      }, waitMs);
    } catch { resolve(false); }
  });
}
