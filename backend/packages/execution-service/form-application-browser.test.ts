import { existsSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { fillField, verifyFilled, type FormField } from './form-filler.js';

let browser: Browser;
let page: Page;
beforeAll(async () => {
  browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
      || (existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined),
  });
});
beforeEach(async () => { page = await browser.newPage(); });
afterEach(async () => { await page.close(); });
afterAll(async () => { await browser?.close(); });

const field = (overrides: Partial<FormField> = {}): FormField => ({
  idx: 0, tag: 'input', type: 'text', label: 'Answer', name: 'answer',
  required: true, options: [], value: '', selector: '#answer', ...overrides,
});

describe('application answer verification', () => {
  it('rejects a site replacing the answer with a different value', async () => {
    await page.setContent('<input id="answer" oninput="this.value=\'Bob\'">');
    await fillField(page, { field: field(), value: 'Alice' });
    expect(await verifyFilled(page, field(), 'Alice')).toEqual({ state: 'rejected', actual: 'Bob' });
  });

  it('rejects a different native select choice', async () => {
    await page.setContent('<select id="answer"><option>Canada</option><option>Japan</option></select>');
    expect(await verifyFilled(page, field({ tag: 'select' }), 'Japan'))
      .toEqual({ state: 'rejected', actual: 'Canada' });
  });

  it('still accepts phone formatting and detects truncation', async () => {
    await page.setContent('<input id="answer">');
    await page.locator('#answer').fill('+1 (555) 123-4567');
    expect((await verifyFilled(page, field(), '+15551234567'))?.state).toBe('reformatted');
    await page.locator('#answer').fill('Alice');
    expect((await verifyFilled(page, field(), 'Alice Smith'))?.state).toBe('truncated');
  });
});

describe('application dropdown ownership', () => {
  it('waits for owned options and ignores hidden or unrelated choices', async () => {
    await page.setContent(`<input id="answer" role="combobox" aria-controls="help own:menu" aria-expanded="false">
      <span id="help">Choose a country</span>
      <div role="listbox"><div role="option" onclick="document.body.dataset.wrong='true'">Canada</div></div>
      <div id="own:menu" role="listbox"><div role="option" hidden>Canada</div></div>
      <script>
        const input = document.getElementById('answer');
        input.addEventListener('input', () => {
          input.setAttribute('aria-expanded', 'true');
          setTimeout(() => {
            const option = document.createElement('div');
            option.setAttribute('role', 'option');
            option.textContent = 'Canada';
            option.onclick = () => {
              input.value = 'Canada';
              input.setAttribute('aria-expanded', 'false');
              document.body.dataset.selected = 'true';
            };
            document.getElementById('own:menu').append(option);
          }, 750);
        }, { once: true });
      </script>`);
    await fillField(page, { field: field({ type: 'combobox' }), value: 'Canada' });
    expect(await page.locator('body').getAttribute('data-selected')).toBe('true');
    expect(await page.locator('body').getAttribute('data-wrong')).toBeNull();
  }, 10_000);

  it('scopes button combobox options to the owned listbox', async () => {
    await page.setContent(`<button id="answer" type="button" role="combobox" aria-controls="own" aria-expanded="false"
        onclick="this.setAttribute('aria-expanded','true')">Choose</button>
      <div role="listbox"><div role="option" onclick="document.body.dataset.wrong='true'">Canada</div></div>
      <div id="own" role="listbox"><div role="option" onclick="
        const button=document.getElementById('answer'); button.textContent='Canada';
        button.setAttribute('aria-expanded','false');">Canada</div></div>`);
    await fillField(page, { field: field({ type: 'combobox' }), value: 'Canada' });
    expect(await page.locator('#answer').textContent()).toBe('Canada');
    expect(await page.locator('body').getAttribute('data-wrong')).toBeNull();
  });

  it('does not submit or accept raw text without a matching suggestion', async () => {
    await page.setContent(`<form onsubmit="event.preventDefault();this.dataset.submitted='true'">
      <input id="answer" role="combobox" aria-controls="missing" aria-expanded="false">
      <button type="submit">Apply</button>
      </form>
      <div role="listbox"><div role="option">Canada</div></div>`);
    await expect(fillField(page, { field: field({ type: 'combobox' }), value: 'Canada' }))
      .rejects.toThrow('No option matching');
    expect(await page.locator('form').getAttribute('data-submitted')).toBeNull();
    expect(await page.locator('#answer').inputValue()).toBe('');
  }, 10_000);
});
