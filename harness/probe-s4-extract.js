/**
 * Probe: check what each stack actually returns for the Wikipedia plain_text page.
 * Run once to find the right extraction pattern for s4.js.
 */
import { createMcpClient } from './adapters/mcp-client.js';
import puppeteer from 'puppeteer-core';
import path from 'path';
import os from 'os';

const URL = 'https://en.wikipedia.org/wiki/Plain_text';

// ── 1. What does CDP see? ─────────────────────────────────────────────────────
{
  const browser = await puppeteer.launch({
    executablePath: path.join(os.homedir(), 'AppData', 'Local', 'ms-playwright', 'chromium-1228', 'chrome-win64', 'chrome.exe'),
    headless: true,
    args: ['--no-sandbox'],
  });
  const page = await browser.newPage();
  await page.goto(URL, { waitUntil: 'networkidle2', timeout: 30000 });

  // Try different selectors
  const paras = await page.evaluate(() => {
    const ps = [...document.querySelectorAll('.mw-parser-output > p')];
    return ps.slice(0, 5).map(p => p.innerText.trim()).filter(t => t.length > 10);
  });
  console.log('CDP paragraphs:');
  paras.forEach((p, i) => console.log(`  [${i}] (${p.length}): ${p.slice(0, 150)}`));

  await browser.close();
}

// ── 2. What does Glazyr see? ──────────────────────────────────────────────────
{
  const c = await createMcpClient({
    command: 'wsl.exe',
    args: ['-d','glazyr-internal','-u','root','--','node','/root/glazyr-mcp/node_modules/@glazyr/mcp/launcher.js'],
  });
  await c.callTool('glazyr_navigate', { url: URL });
  const peek = await c.callTool('glazyr_peek', { full: true });
  const text = peek.content[0].text;
  console.log('\nGlazyr peek (first 2000):\n', text.slice(0, 2000));
  await c.close();
}

// ── 3. What does Playwright see? ─────────────────────────────────────────────
{
  const c = await createMcpClient({
    command: 'npx',
    args: ['--yes','@playwright/mcp@latest','--headless','--browser','chromium'],
  });
  await c.callTool('browser_navigate', { url: URL });
  const snap = await c.callTool('browser_snapshot', {});
  const text = snap.content.map(x => x.text).join('\n');
  console.log('\nPlaywright snapshot (first 2000):\n', text.slice(0, 2000));
  await c.close();
}
