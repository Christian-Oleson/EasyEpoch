import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// How the picker behaves inside different host pages: forms, iframes, shadow
// roots, strict security policies, small screens and so on.
const dist = (file: string) => readFileSync(join(__dirname, '../dist', file), 'utf8');
const JS = dist('easyepoch.js');
const CSS = dist('easyepoch.css');

const wrapper = '.easyepoch-wrapper';
const timeInput = '.easyepoch-time-section input';

async function load(page: Page, body = '', headers: Record<string, string> = {}) {
  await page.route('http://picker.test/**', (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/e.js') return route.fulfill({ contentType: 'text/javascript', body: JS });
    if (pathname === '/e.css') return route.fulfill({ contentType: 'text/css', body: CSS });
    return route.fulfill({
      contentType: 'text/html',
      headers,
      body: `<!doctype html><link rel="stylesheet" href="/e.css"><body><button id="open">Open</button>${body}<script src="/e.js"></script>`,
    });
  });
  await page.goto('http://picker.test/');
}

// Creates window.picker, records its events in window.log, and opens it.
const create = (page: Page, mount?: string) => page.evaluate((sel) => {
  const w = window as any;
  w.log = [];
  const opts = { selectedDate: new Date(2024, 5, 15, 9, 0) };
  w.picker = sel ? new w.EasyEpoch(sel, opts) : new w.EasyEpoch(opts);
  w.picker.on('submit', (_d: Date, r: string) => w.log.push(r));
  w.picker.on('close', () => w.log.push('close'));
  document.getElementById('open')!.onclick = () => w.picker.open();
}, mount);
const log = (page: Page) => page.evaluate(() => (window as any).log);
const readable = (page: Page) => page.evaluate(() => (window as any).picker.readableDate);

test('Enter in the time input does not submit a surrounding form', async ({ page }) => {
  await load(page, '<form><input name="a"><div id="host"></div><button>Save</button></form>');
  await create(page, '#host');
  await page.evaluate(() => {
    document.querySelector('form')!.onsubmit = (e) => { e.preventDefault(); (window as any).log.push('FORM'); };
  });
  await page.click('#open');
  await page.click('.easyepoch-icon-time');
  await page.focus(timeInput);
  await page.keyboard.press('Enter');
  expect(await log(page)).toEqual([]);
  await expect(page.locator(wrapper)).toBeVisible();
});

test('holding Enter opens once and submits once', async ({ page }) => {
  await load(page);
  await create(page);
  await page.focus('#open');
  for (let i = 0; i < 4; i++) await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  expect(await log(page)).toEqual([]);
  await expect(page.locator(wrapper)).toBeVisible();

  // Held again: submits, and the repeats do not reopen it via the trigger.
  for (let i = 0; i < 4; i++) await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  expect(await log(page)).toEqual(['15th June 2024 09:00 AM']);
  await expect(page.locator(wrapper)).toBeHidden();

  // A fresh press on the trigger still works.
  await page.keyboard.press('Enter');
  await expect(page.locator(wrapper)).toBeVisible();
});

test('dragging out of the box keeps it open; clicking the overlay closes it', async ({ page }) => {
  await load(page);
  await create(page);
  await page.click('#open');
  await page.click('.easyepoch-icon-time');
  await page.hover(timeInput);
  await page.mouse.down();
  await page.mouse.move(20, 300);
  await page.mouse.up();
  await expect(page.locator(wrapper)).toBeVisible();

  await page.mouse.click(20, 300);
  await expect(page.locator(wrapper)).toBeHidden();
  expect(await log(page)).toEqual(['close']);
});

test('keyboard and focus work when mounted inside an iframe', async ({ page }) => {
  await load(page, '<iframe id="frame" width="600" height="600"></iframe>');
  await page.evaluate((css) => {
    const w = window as any;
    const doc = (document.getElementById('frame') as HTMLIFrameElement).contentDocument!;
    const style = doc.createElement('style');
    style.textContent = css;
    doc.head.append(style);
    w.picker = new w.EasyEpoch(doc.body, { selectedDate: new Date(2024, 5, 15, 9, 0) });
    document.getElementById('open')!.onclick = () => w.picker.open();
  }, CSS);
  await page.click('#open');
  await page.keyboard.press('ArrowRight');
  expect(await readable(page)).toBe('16th June 2024 09:00 AM');
  await page.keyboard.press('Escape');
  await expect(page.frameLocator('#frame').locator(wrapper)).toBeHidden();
  await expect(page.locator('#open')).toBeFocused();
});

test('keyboard and focus work inside a shadow root', async ({ page }) => {
  await load(page, '<div id="host"></div>');
  await page.evaluate((css) => {
    const w = window as any;
    const root = document.getElementById('host')!.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>${css}</style><button id="inner">Open</button><div></div>`;
    w.picker = new w.EasyEpoch(root.querySelector('div'), { selectedDate: new Date(2024, 5, 15, 9, 0) });
    root.querySelector('button')!.onclick = () => w.picker.open();
  }, CSS);
  await page.click('#inner');
  for (let i = 0; i < 12; i++) await page.keyboard.press('Tab');
  await page.click('.easyepoch-icon-time');
  await page.focus(timeInput);
  await page.keyboard.press('ArrowDown');
  expect(await readable(page)).toMatch(/^15th June 2024/);
  await page.keyboard.press('Escape');
  await expect(page.locator('#inner')).toBeFocused();
});

test('works on a page that enforces Trusted Types', async ({ page }) => {
  await load(page, '', {
    'content-security-policy': "default-src 'self'; require-trusted-types-for 'script'; trusted-types 'none'",
  });
  await create(page);
  await page.click('#open');
  await expect(page.locator(wrapper)).toBeVisible();
});

test('fits a 320px screen, with the calendar centred in the box', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await load(page);
  await create(page);
  await page.click('#open');
  const { box, table, clipped } = await page.evaluate(() => {
    const $ = (s: string) => document.querySelector(s)!;
    const rect = (s: string) => { const r = $(s).getBoundingClientRect(); return { left: r.left, right: r.right }; };
    const el = $('.easyepoch-date-picker');
    return { box: rect('.easyepoch-date-picker'), table: rect('.easyepoch-calender table'), clipped: el.scrollWidth > el.clientWidth };
  });
  expect(box.left).toBeGreaterThanOrEqual(0);
  expect(box.right).toBeLessThanOrEqual(320);
  expect(table.left - box.left).toBeCloseTo(box.right - table.right, 0);
  expect(clipped).toBe(false);
});

test('arrow keys follow the visual direction on right-to-left pages', async ({ page }) => {
  await load(page);
  await page.evaluate(() => { document.documentElement.dir = 'rtl'; });
  await create(page);
  await page.click('#open');
  await page.keyboard.press('ArrowRight');
  expect(await readable(page)).toMatch(/^14th/);
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  expect(await readable(page)).toMatch(/^16th/);
});

test('the page behind does not scroll while the picker is open', async ({ page }) => {
  await load(page, '<div style="height: 3000px"></div>');
  await create(page);
  const wheel = async () => {
    await page.mouse.move(20, 300);
    await page.mouse.wheel(0, 200);
    await page.waitForTimeout(150);
    return page.evaluate(() => window.scrollY);
  };
  await page.click('#open');
  expect(await wheel()).toBe(0);
  await page.keyboard.press('Escape');
  expect(await wheel()).toBeGreaterThan(0);
});

test('the selected day is marked in forced-colors mode', async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active' });
  await load(page);
  await create(page);
  await page.click('#open');
  const background = (sel: string) => page.locator(sel).evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(await background('td.active')).not.toBe(await background('td:text-is("20")'));
});

test.describe('daylight saving', () => {
  test.use({ timezoneId: 'America/New_York' });

  test('a skipped time is reported as the time actually selected', async ({ page }) => {
    await load(page);
    const result = await page.evaluate(() => {
      const w = window as any;
      const p = new w.EasyEpoch({ selectedDate: new Date(2024, 2, 9, 2, 30) });
      const key = () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      p.open();
      key();
      const skipped = [p.readableDate, p.selectedDate.getHours()];
      key();
      return { skipped, after: p.readableDate };
    });
    expect(result.skipped).toEqual(['10th March 2024 03:30 AM', 3]);
    expect(result.after).toBe('11th March 2024 02:30 AM');
  });
});
