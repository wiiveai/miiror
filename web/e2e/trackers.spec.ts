import { expect, test, type Page } from '@playwright/test';

// Section 05 against the made-up snapshot in fixtures/trackers, which the dev server answers under /data/trackers/.
test.use({ viewport: { width: 1440, height: 900 } });

const LINE = /^Tracker data: WhoTracks\.me by Ghostery, 2026-11, CC BY 4\.0\./;

/** Every request for a snapshot file, and anything the referrer's host leaked into. */
function watch(page: Page) {
  const files: string[] = [], other: string[] = [], errors: string[] = [];
  const oneTimeName = /^https:\/\/[0-9a-f]{40}\.d\.localhost\/x$/;
  void page.route(oneTimeName, (route) => route.fulfill({ status: 204 }));
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('request', (r) => {
    const url = new URL(r.url());
    // The page load itself carries the Referer this test hands the browser. Everything after it is the page's doing.
    if (url.protocol === 'data:' || url.protocol === 'blob:' || r.isNavigationRequest()) return;
    if (url.pathname.startsWith('/data/trackers/')) {
      files.push(url.pathname.slice('/data/trackers/'.length) + url.search);
      // A snapshot request is a bare GET: no Referer, no cookie, no body.
      const h = r.headers();
      if (h.referer || h.cookie || r.method() !== 'GET' || r.postData() != null) errors.push(`snapshot request carried more than its path: ${r.method()} ${url.pathname} ${JSON.stringify(h)}`);
    } else if (!oneTimeName.test(r.url())) other.push(`${url.pathname}${url.search} ${r.postData() ?? ''} ${JSON.stringify(r.headers())}`);
  });
  return { files, other, errors };
}

async function open(page: Page, referer?: string) {
  await page.goto('/', referer ? { referer } : {});
  await page.locator('#s5').evaluate((el) => el.scrollIntoView({ block: 'start' }));
}

test('a matched referrer shows that site, its 8 largest companies, and asks for 1 file', async ({ page }) => {
  const seen = watch(page);
  await open(page, 'https://www.news.example/story?id=7');
  await expect(page.locator('#refHead')).toHaveText("You came from news.example. Here's who has code there.");
  await expect(page.locator('#refLede')).toContainText('10 companies have code on news.example');
  await expect(page.locator('#refLede')).toContainText('Each one that ran on the page you read got its own copy of you. These are the 8 seen most.');

  const rows = page.locator('#trk li');
  await expect(rows).toHaveCount(8);
  await expect(rows.locator('b')).toHaveText(['AdCo', 'StatCo', 'SocialCo', 'VidCo', 'BidCo', 'TagCo', 'ChatCo', 'CdnCo']);
  // What it collects is the wording in _meta.json and nothing else.
  await expect(rows.nth(0)).toContainText("A cookie, set or sent back. The address of the page you're on. Seen on 90% of page loads there. Answers from Ashburn, Virginia.");
  await expect(rows.nth(0).locator('.tag')).toHaveText('Ads');
  await expect(rows.nth(5).locator('span').last()).toHaveText('Seen on 40% of page loads there.');

  const nodes = page.locator('#diffStage .node');
  await expect(nodes).toHaveCount(8);
  await expect(nodes.nth(0)).toHaveText('AdCoAdsAshburn, Virginia');
  await expect(nodes.nth(2)).toHaveText('SocialCoSocialSingapore');
  await expect(nodes.nth(3)).toHaveText('VidCoVideo');

  await expect(page.locator('#s5 .trkline')).toHaveText(LINE);
  await expect(page.locator('footer .trkline')).toHaveText(LINE);
  // The copy owns up to the Referer header the browser sent with the page load, then names the 1 request the page added.
  await expect(page.locator('#s5 .trkhow')).toContainText("Your browser named the site you came from to our server when it asked for this page. That's the Referer header, and we don't keep it.");
  await expect(page.locator('#s5 .trkhow')).toContainText("this page asked our server for 1 file named after it. That's the only place this page sent the name");
  await expect(page.locator('#s5 .trkhow')).toContainText("What a company collects was measured across every site it's on, not on this one alone.");
  await expect(page.locator('#s5 .trkhow')).toContainText('Server places: Looked up from the build machine.');
  await expect(page.locator('#s5 .trkpick')).toBeHidden();

  expect(seen.files.sort()).toEqual(['_meta.json', '_sites.json', 'ne/news.example.json']);
  // The referrer's host is in no other request: not a path, a query, a header or a body.
  expect(seen.other.filter((r) => r.includes('news.example'))).toEqual([]);
  expect(seen.errors).toEqual([]);
});

test('no referrer shows a typical news site, says so, and can switch to shopping or social', async ({ page }) => {
  const seen = watch(page);
  await open(page);
  await expect(page.locator('#refHead')).toHaveText("We can't see where you came from. Here's a typical news site instead.");
  // A stand-in is never called the visitor's own site: nothing here says a company got a copy of "you".
  await expect(page.locator('#refLede')).toHaveText('4 companies have code on daily.example, which stands in for a typical news site. Each one gets its own copy of whoever reads a page it runs on.');
  await expect(page.locator('#s5 .trkhow')).not.toContainText('came from');
  await expect(page.locator('#trk li b')).toHaveText(['AdCo', 'StatCo', 'SocialCo', 'VidCo']);
  await expect(page.locator('#diffStage .node')).toHaveCount(4);
  await expect(page.locator('#s5 .trkline')).toHaveText(LINE);
  await expect(page.locator('footer .trkline')).toHaveText(LINE);

  await page.locator('#s5 .trkpick button', { hasText: 'shopping site' }).click();
  await expect(page.locator('#refHead')).toContainText("Here's a typical shopping site instead.");
  await expect(page.locator('#trk li b')).toHaveText(['AdCo', 'BidCo', 'ChatCo']);
  await expect(page.locator('#diffStage .node')).toHaveCount(3);
  await expect(page.locator('#refLede')).toContainText('shop.example');

  expect(seen.files.sort()).toEqual(['_meta.json', '_top.json']);
  expect(seen.errors).toEqual([]);
});

test('a referrer the snapshot does not have never leaves the browser', async ({ page }) => {
  const seen = watch(page);
  await open(page, 'https://blog.nowhere.example/post');
  await expect(page.locator('#refHead')).toHaveText("You came from blog.nowhere.example. It's not in our tracker data, so here's a typical news site.");
  await expect(page.locator('#trk li')).toHaveCount(4);
  await expect(page.locator('#s5 .trkhow')).toContainText('here in your browser. This page sent it nowhere. Your browser named it to our server in the Referer header when it asked for this page');
  await expect(page.locator('#refLede')).not.toContainText('copy of you');
  expect(seen.files.sort()).toEqual(['_meta.json', '_sites.json', '_top.json']);
  expect([...seen.files, ...seen.other].filter((r) => r.includes('nowhere'))).toEqual([]);
  expect(seen.errors).toEqual([]);
});

test('a listed site whose file is gone falls back to a typical site', async ({ page }) => {
  const seen = watch(page);
  await open(page, 'https://gone.example/');
  await expect(page.locator('#refHead')).toContainText("here's a typical news site.");
  await expect(page.locator('#trk li')).toHaveCount(4);
  expect(seen.files.sort()).toEqual(['_meta.json', '_sites.json', '_top.json', 'go/gone.example.json']);
  expect(seen.errors).toEqual([]);
});

for (const [name, fulfil] of [
  ['404s', { status: 404, contentType: 'text/plain', body: '404 page not found\n' }],
  ['answers with the page itself', { status: 200, contentType: 'text/html', body: '<!doctype html><title>miiror</title>' }],
  ['answers with broken JSON', { status: 200, contentType: 'application/json', body: '{"line":' }],
] as const) {
  test(`a missing snapshot names no company: the edge ${name}`, async ({ page }) => {
    const seen = watch(page);
    const errors: string[] = [];
    page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('404')) errors.push(m.text()); });
    await page.route('**/data/trackers/**', (route) => route.fulfill(fulfil));
    await open(page, 'https://www.news.example/story');
    await expect.poll(() => seen.files.length).toBeGreaterThan(0);
    await page.waitForTimeout(300);
    await expect(page.locator('#refHead')).toHaveText('You came from www.news.example.');
    await expect(page.locator('#trk li')).toHaveCount(0);
    await expect(page.locator('#diffStage .node')).toHaveCount(0);
    await expect(page.locator('.trkline')).toHaveCount(1); // the hidden one in the section, none in the footer
    await expect(page.locator('#s5 .trkline')).toBeHidden();
    await expect(page.locator('#s5 .trkhow')).toBeHidden();
    await expect(page.locator('#refLede')).toHaveText('');
    // With no site list there is nothing to match, so no site file is asked for.
    expect(seen.files.sort()).toEqual(['_meta.json', '_sites.json']);
    expect([...seen.errors, ...errors]).toEqual([]);
  });
}

// The referrer's host is whatever the last page says it is. A long one must wrap, not widen the page.
for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test.describe(`at ${viewport.width} x ${viewport.height}`, () => {
    test.use({ viewport });
    for (const [name, referer] of [
      ['a matched referrer', 'https://www.news.example/story'],
      ['no referrer', undefined],
      ['a referrer with a 250-character host', `https://${Array(4).fill('a'.repeat(60)).join('.')}.example/`],
    ] as const) {
      test(`${name} does not scroll sideways`, async ({ page }) => {
        await open(page, referer);
        await expect(page.locator('#trk li').first()).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
      });
    }
  });
}
