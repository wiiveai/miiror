import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { makeZip } from '../tests/helpers/zip';

// Section 08 path 1: a Meta export is read in the browser, and reading it sends nothing.

const NAME = 'your_activity_off_meta_technologies.json';
const fixture = readFileSync(fileURLToPath(new URL(`../fixtures/meta/${NAME}`, import.meta.url)));
const zip = makeZip([
  { name: 'start_here.html', data: '<html></html>' },
  { name: `apps_and_websites_off_of_facebook/${NAME}`, data: fixture },
]);

test.use({ locale: 'en-GB', timezoneId: 'UTC' });

/** Loads the page, scrolls to 08 and waits for the worker, so the script fetch is over before any file is touched. */
async function open(page: Page) {
  const errors: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.route(/^https:\/\/[0-9a-f]{40}\.d\.localhost\/x$/, (route) => route.fulfill({ status: 204 }));
  await page.goto('/');
  await expect(page.locator('#log .row.id')).toBeVisible({ timeout: 15000 });
  // Sections above 08 finish loading after the first scroll and move it, so scroll again until the worker answers.
  await expect(async () => {
    await page.locator('#s8').evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await expect(page.locator('.metabox')).toHaveAttribute('data-ready', '1', { timeout: 1500 });
  }).toPass({ timeout: 15000 });
  await page.waitForLoadState('networkidle');
  return errors;
}

/** Every request from here on, the worker's included. */
function requests(page: Page) {
  const seen: string[] = [];
  page.on('request', (r) => seen.push(`${r.method()} ${r.url()}`));
  return seen;
}

/** Drops a file on the zone the way a visitor does: a real DataTransfer in a real drop event. */
async function drop(page: Page, name: string, bytes: Buffer) {
  const dt = await page.evaluateHandle(([n, b64]) => {
    const d = new DataTransfer();
    d.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], n));
    return d;
  }, [name, bytes.toString('base64')] as const);
  await page.locator('#drop').dispatchEvent('dragenter', { dataTransfer: dt });
  await page.locator('#drop').dispatchEvent('drop', { dataTransfer: dt });
}

const ROWS = [
  ['Tallow & Finch Outfitters', '9', '3 Mar 2021', '16 Oct 2025'],
  ['northgate-cycles.example', '6', '9 Apr 2021', '28 Feb 2024'],
  ['Café Orbit', '4', '16 May 2021', '8 Feb 2023'],
  ['Lumen Parcel Co.', '3', '22 Jun 2021', '18 Aug 2022'],
  ['Quillfeather Games', '3', '29 Jul 2021', '24 Sept 2022'],
  ['harbor-pantry.example', '2', '4 Sept 2021', '3 Apr 2022'],
  ['Odd Kettle Tea', '2', '17 Nov 2021', '9 Nov 2026'],
  ['Brindle Street Pharmacy', '1', '', ''],
];

async function expectList(page: Page) {
  await expect(page.locator('.metasum')).toHaveText('8 businesses sent Meta 30 events about you, from 3 Mar 2021 to 9 Nov 2026.');
  const rows = await page.locator('.metalist tbody tr').evaluateAll((trs) => trs.map((tr) => [...tr.children].map((td) => td.textContent)));
  expect(rows).toEqual(ROWS);
}

test('a dropped zip is read with 0 requests, and lists each business by count', async ({ page }) => {
  const errors = await open(page);
  const seen = requests(page);
  await drop(page, 'facebook-export.zip', zip);
  await expectList(page);
  await page.waitForTimeout(500);
  expect(seen, 'requests while the file was read').toEqual([]);
  expect(errors).toEqual([]);
});

test('a picked JSON file is read with the network off', async ({ page, context }) => {
  const errors = await open(page);
  const seen = requests(page);
  await context.setOffline(true);
  await page.locator('#metafile').setInputFiles({ name: NAME, mimeType: 'application/json', buffer: fixture });
  await expectList(page);
  await page.waitForTimeout(500);
  expect(seen, 'requests while the file was read').toEqual([]);
  expect(errors).toEqual([]);
});

test('the download guide sits beside the drop zone', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);
  await expect(page.locator('#metaguide li')).toHaveCount(7);
  await expect(page.locator('#metaguide')).toContainText('Export your information');
  const zone = (await page.locator('#drop').boundingBox())!, guide = (await page.locator('#metaguide').boundingBox())!;
  expect(guide.x).toBeGreaterThan(zone.x + zone.width);
  expect(guide.y).toBeLessThan(zone.y + zone.height);
});

test('a wrong file and a damaged file each get a plain message, with 0 requests', async ({ page }) => {
  const errors = await open(page);
  const seen = requests(page);

  await drop(page, 'holiday.jpg', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]));
  await expect(page.locator('.metafail')).toHaveText(`That isn't a Meta export. We expected the zip Meta gave you, or ${NAME} from inside it. It never left your machine.`);

  await drop(page, 'facebook-export.zip', zip.subarray(0, zip.length - 60));
  await expect(page.locator('.metafail')).toContainText("We can't open that zip. It's damaged or the download stopped early.");
  await expect(page.locator('.metafail')).toContainText(NAME);

  await drop(page, 'posts.json', Buffer.from('{"posts_v2":[]}'));
  await expect(page.locator('.metafail')).toContainText("That's JSON, but it isn't “Your activity off Meta technologies”.");

  // A good file after a bad one replaces the message.
  await drop(page, 'facebook-export.zip', zip);
  await expectList(page);
  await expect(page.locator('.metafail')).toHaveCount(0);
  expect(seen, 'requests while the files were read').toEqual([]);
  expect(errors).toEqual([]);
});

test('the list fits a phone, and the wipe button clears it', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  await page.locator('#metafile').setInputFiles({ name: 'facebook-export.zip', mimeType: 'application/zip', buffer: zip });
  await expectList(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await page.locator('#wipe').click();
  await expect(page.locator('.metalist')).toHaveCount(0);
});

test('the 0-request check would catch a request made from a worker', async ({ page }) => {
  // The control for the tests above: if this listener were blind to workers, they would prove nothing.
  await open(page);
  const seen = requests(page);
  await page.evaluate(() => { new Worker(URL.createObjectURL(new Blob([`fetch('${location.origin}/api/readout?from=worker')`], { type: 'text/javascript' }))); });
  await expect.poll(() => seen).toContain('GET http://localhost:4173/api/readout?from=worker');
});

test('markup in the export and in the file name is shown as text', async ({ page }) => {
  const errors = await open(page);
  await page.evaluate(() => { (window as unknown as { pwned: number }).pwned = 0; });
  const evil = '<img src=x onerror="window.pwned=1"><script>window.pwned=2</script><b>bold</b>';
  const json = JSON.stringify({ off_facebook_activity_v2: [{ name: evil, events: [{ id: 1, type: 'PAGE_VIEW', timestamp: 1700000000 }] }] });
  await drop(page, '<img src=x onerror="window.pwned=3">.json', Buffer.from(json));
  await expect(page.locator('.metalist tbody td').first()).toHaveText(evil);
  expect(await page.locator('#metaout :is(img, script, b)').count()).toBe(0);
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => (window as unknown as { pwned: number }).pwned)).toBe(0);
  expect(errors).toEqual([]);
});

test('a file naming thousands of businesses shows a capped list, and long names stay inside a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  const list = Array.from({ length: 1200 }, (_, i) => ({ name: i ? `shop-${i}` : 'W'.repeat(4000), events: Array.from({ length: i ? 1 : 3 }, () => ({ timestamp: 1700000000 + i })) }));
  await page.locator('#metafile').setInputFiles({ name: `${'long-name-'.repeat(30)}.json`, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ off_facebook_activity_v2: list })) });
  await expect(page.locator('.metasum')).toContainText('1,200 businesses sent Meta 1,202 events about you');
  await expect(page.locator('.metalist tbody tr')).toHaveCount(25);
  await expect(page.locator('.metalist tbody td').first()).toHaveText(`${'W'.repeat(120)}…`);
  await page.getByRole('button', { name: 'Show the top 1,000' }).click();
  await expect(page.locator('.metalist tbody tr')).toHaveCount(1000);
  await expect(page.locator('#metaout')).toContainText('The list stops at the 1,000 with the most events. The totals above count all 1,200.');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
});

test('a read that never ends is stopped after 30 seconds, and the next file still reads', async ({ page }) => {
  await page.clock.install();
  const errors = await open(page);
  // A worker that never answers, the way one stuck on a hostile file wouldn't.
  await page.evaluate(() => {
    const w = window as unknown as { realPost: Worker['postMessage'] };
    w.realPost = Worker.prototype.postMessage;
    Worker.prototype.postMessage = () => {};
  });
  await drop(page, 'facebook-export.zip', zip);
  await expect(page.locator('.metabox')).toHaveAttribute('data-state', 'reading');
  await page.clock.fastForward(29_000);
  await expect(page.locator('.metafail')).toHaveCount(0);
  await page.clock.fastForward(2_000);
  await expect(page.locator('.metafail')).toContainText('That file took over 30 seconds to read, so we stopped.');
  await expect(page.locator('.metafail')).toContainText(NAME);
  // The stuck worker was ended, not left running.
  await expect(page.locator('.metabox')).not.toHaveAttribute('data-ready', '1', { timeout: 15000 });

  await page.evaluate(() => { Worker.prototype.postMessage = (window as unknown as { realPost: Worker['postMessage'] }).realPost; });
  await drop(page, 'facebook-export.zip', zip);
  await expectList(page);
  await page.clock.fastForward(60_000);
  await expect(page.locator('.metafail')).toHaveCount(0);
  expect(errors).toEqual([]);
});

// The policy the edge sends with every response, read out of the Go source so this test moves with it.
const server = readFileSync(fileURLToPath(new URL('../../edge/server/server.go', import.meta.url)), 'utf8');
const csp = [...server.match(/const csp = ([^\n]+\n[^\n]+)/)![1].matchAll(/"([^"]*)"/g)].map((m) => m[1]).join('') + "; connect-src 'self' https://*.d.localhost";

for (const vp of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`reads a zip under the edge's policy, with reduced motion and no WebGL, at ${vp.width} x ${vp.height}`, async ({ page }) => {
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    await page.setViewportSize(vp);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript(() => {
      const real = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
        return /webgl/i.test(type) ? null : (real as (...a: unknown[]) => unknown).call(this, type, ...rest);
      } as typeof real;
    });
    // Every response, the worker's script included, carries the edge's header.
    await page.route('**/*', async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, headers: { ...response.headers(), 'content-security-policy': csp } });
    });
    const errors = await open(page);
    expect(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches && !document.createElement('canvas').getContext('webgl'))).toBe(true);
    const seen = requests(page);
    await drop(page, 'facebook-export.zip', zip);
    await expectList(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    const box = (await page.locator('.metabox').boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(vp.width);
    expect(seen, 'requests while the file was read').toEqual([]);
    // Answering the document from the test cuts the dev server's own reload socket. That is the harness, not the page.
    expect(errors.filter((e) => !/webgl|websocket|vite/i.test(e))).toEqual([]);
    // Last, show the policy was in force all along: it allows no inline script, so this one must not run.
    const ran = await page.evaluate(() => {
      const s = document.createElement('script');
      s.textContent = 'window.inlineRan = 1';
      document.head.append(s);
      return (window as unknown as { inlineRan?: number }).inlineRan ?? 0;
    });
    expect(ran, 'an inline script ran, so the policy was not applied').toBe(0);
  });
}
