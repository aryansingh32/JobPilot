import { existsSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { fillField, invalidFieldIdx, scanForm, verifyFilled, verifyApplicationPage } from './form-filler.js';

const FORM = `<form>
<label for="fn">First name *</label><input id="fn" name="first_name" required>
<label for="ph">Phone *</label><input id="ph" name="phone" maxlength="5" required>
<input name="beecatcher" style="position:absolute;left:-5000px" tabindex="-1">
<label for="c">Country *</label>
<div id="rs"><input id="c" role="combobox" aria-expanded="false" aria-autocomplete="list"><div id="sv"></div><div id="menu" role="listbox" hidden></div></div>
<script>(() => {
  const c = document.getElementById('c'), menu = document.getElementById('menu'), sv = document.getElementById('sv');
  const opts = ['Australia','United States','Austria'];
  const show = () => { menu.hidden = false; c.setAttribute('aria-expanded','true'); menu.innerHTML = opts.map(o => '<div role="option">'+o+'</div>').join(''); };
  c.addEventListener('focus', show); c.addEventListener('click', show);
  // commits on mousedown only, like react-select (a bare click handler does nothing)
  menu.addEventListener('mousedown', e => { const o = e.target.closest('[role=option]'); if (!o) return; sv.className='singleValue'; sv.textContent = o.textContent; menu.hidden = true; c.setAttribute('aria-expanded','false'); c.value=''; });
})();</script></form>`;

let browser: Browser;
let page: Page;
beforeAll(async () => { browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || (existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined) }); page = await browser.newPage(); });
afterAll(async () => { await browser.close(); });

const frameHost = `<h1>Careers</h1><iframe id="f" srcdoc='${FORM.replace(/'/g, '&#39;')}' style="width:600px;height:500px"></iframe>`;

describe('form scanning in the browser', () => {
  it('finds a form inside an iframe, skips the honeypot, fills and verifies', async () => {
    await page.setContent(frameHost);
    await page.waitForTimeout(300);
    const fields = await scanForm(page);
    const labels = fields.map((f) => f.label);
    expect(labels).toContain('First name');
    expect(fields.some((f) => f.name === 'beecatcher')).toBe(false);
    const fn = fields.find((f) => f.name === 'first_name')!;
    await fillField(page, { field: fn, value: 'Asha' });
    expect((await verifyFilled(page, fn, 'Asha'))?.state).toBe('ok');
    const ph = fields.find((f) => f.name === 'phone')!;
    await fillField(page, { field: ph, value: '+91 98765 43210' });
    expect((await verifyFilled(page, ph, '+91 98765 43210'))?.state).toBe('truncated');
  });

  it('commits a mousedown-only dropdown and picks US, not Australia', async () => {
    await page.setContent(FORM);
    const fields = await scanForm(page);
    const c = fields.find((f) => f.type === 'combobox')!;
    await fillField(page, { field: c, value: 'US' }).catch((e) => { throw e; });
    expect(await page.locator('#sv').textContent()).toBe('United States');
  });

  it('flags invalid fields', async () => {
    await page.setContent(FORM);
    await scanForm(page);
    expect((await invalidFieldIdx(page)).length).toBeGreaterThan(0);
  });
});

describe('split date widgets', () => {
  it('scans month/day/year boxes as one date and fills all three', async () => {
    await page.setContent(`<div data-automation-id="formField-dob"><label>Date of Birth</label>
      <input data-automation-id="dateSectionMonth-input"><input data-automation-id="dateSectionDay-input"><input data-automation-id="dateSectionYear-input"></div>`);
    const fields = await scanForm(page);
    const d = fields.filter((f) => f.type === 'datesplit');
    expect(d).toHaveLength(1);
    expect(fields).toHaveLength(1);
    await fillField(page, { field: d[0], value: '05/03/1999' });
    expect(await page.locator('[data-automation-id=dateSectionMonth-input]').inputValue()).toBe('03');
    expect(await page.locator('[data-automation-id=dateSectionDay-input]').inputValue()).toBe('05');
    expect(await page.locator('[data-automation-id=dateSectionYear-input]').inputValue()).toBe('1999');
  });
});

describe('P0 field acceptance regressions', () => {
  it('rejects a nonempty value substituted by the page', async () => {
    await page.setContent('<label for="name">First name *</label><input id="name" required value="Wrong person">');
    const [field] = await scanForm(page);
    expect((await verifyFilled(page, field, 'Asha'))?.state).toBe('rejected');
  });

  it('verifies native radio and checkbox state', async () => {
    await page.setContent(`<fieldset><legend>Relocate *</legend>
      <label><input type="radio" name="relocate" value="yes" required>Yes</label>
      <label><input type="radio" name="relocate" value="no">No</label></fieldset>
      <label><input type="checkbox" required>I agree to terms</label>`);
    const fields = await scanForm(page);
    const radio = fields.find((f) => f.type === 'radio')!;
    await fillField(page, { field: radio, value: 'Yes' });
    expect((await verifyFilled(page, radio, 'Yes'))?.state).toBe('ok');
    expect((await verifyFilled(page, radio, 'No'))?.state).toBe('rejected');
    const checkbox = fields.find((f) => f.type === 'checkbox')!;
    expect((await verifyFilled(page, checkbox, 'Yes'))?.state).toBe('rejected');
    await fillField(page, { field: checkbox, value: 'Yes' });
    expect((await verifyFilled(page, checkbox, 'Yes'))?.state).toBe('ok');
  });

  it('detects a file upload cleared after selection', async () => {
    await page.setContent('<label for="resume">Resume *</label><input id="resume" type="file" required>');
    const [field] = await scanForm(page);
    await page.locator('#resume').setInputFiles({ name: 'resume.pdf', mimeType: 'application/pdf', buffer: Buffer.from('test resume') });
    expect((await verifyFilled(page, field, 'resume.pdf'))?.state).toBe('ok');
    await page.locator('#resume').setInputFiles([]);
    expect((await verifyFilled(page, field, 'resume.pdf'))?.state).toBe('rejected');
  });

  it('verifies committed dropdowns and rejects a different option', async () => {
    await page.setContent(FORM);
    const field = (await scanForm(page)).find((f) => f.type === 'combobox')!;
    await fillField(page, { field, value: 'United States' });
    expect((await verifyFilled(page, field, 'United States'))?.state).toBe('ok');
    expect((await verifyFilled(page, field, 'Austria'))?.state).toBe('rejected');
  });

  it('verifies every segment of a date', async () => {
    await page.setContent(`<div data-automation-id="formField-dob"><label>Date of birth *</label>
      <input data-automation-id="dateSectionMonth-input"><input data-automation-id="dateSectionDay-input"><input data-automation-id="dateSectionYear-input"></div>`);
    const [field] = await scanForm(page);
    await fillField(page, { field, value: '2000-05-12' });
    expect((await verifyFilled(page, field, '2000-05-12'))?.state).toBe('ok');
    await page.locator('[data-automation-id="dateSectionYear-input"]').fill('2001');
    expect((await verifyFilled(page, field, '2000-05-12'))?.state).toBe('rejected');
  });
});

it('does not normalize a different email address into the requested address', async () => {
  await page.setContent('<label for="email">Email *</label><input id="email" type="email" required value="asha.rao@example.test">');
  const [field] = await scanForm(page);
  expect((await verifyFilled(page, field, 'asharao@example.test'))?.state).toBe('rejected');
});

it('blocks submission when a conditional required field appears after filling', async () => {
  await page.setContent('<label for="name">Name *</label><input id="name" required>');
  const [field] = await scanForm(page);
  await fillField(page, { field, value: 'Asha' });
  const answers = [{ field, value: 'Asha' }];
  expect(await verifyApplicationPage(page, answers)).toEqual([]);
  await page.evaluate(() => document.body.insertAdjacentHTML('afterbegin', '<label for="extra">Employee referral *</label><input id="extra" required>'));
  const missing = await verifyApplicationPage(page, answers);
  expect(missing.map((f) => f.label)).toEqual(['Employee referral']);
});

it('blocks submission when a previously accepted required value changes', async () => {
  await page.setContent('<label for="name">First name *</label><input id="name" required>');
  const [field] = await scanForm(page);
  await fillField(page, { field, value: 'Asha' });
  await page.locator('#name').fill('Wrong person');
  expect((await verifyApplicationPage(page, [{ field, value: 'Asha' }])).map((f) => f.label)).toEqual(['First name']);
});

it('blocks a populated required value that violates the native validation constraint', async () => {
  await page.setContent('<label for="code">Postal code *</label><input id="code" required pattern="[0-9]{6}">');
  const [field] = await scanForm(page);
  await fillField(page, { field, value: '123' });
  expect((await verifyApplicationPage(page, [{ field, value: '123' }])).map((f) => f.label)).toEqual(['Postal code']);
});
