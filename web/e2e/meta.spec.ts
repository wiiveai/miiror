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
  await page.goto('/');
  await expect(page.locator('#log .row.id')).toBeVisible();
  await page.locator('#s8').evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await expect(page.locator('.metabox')).toHaveAttribute('data-ready', '1');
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
