import { createMcpClient } from './adapters/mcp-client.js';
import puppeteer from 'puppeteer-core';
import path from 'path';
import os from 'os';

const URL = 'https://en.wikipedia.org/wiki/Plain_text';

// CDP — wait longer and try different selectors
{
  const browser = await puppeteer.launch({
    executablePath: path.join(os.homedir(), 'AppData', 'Local', 'ms-playwright', 'chromium-1228', 'chrome-win64', 'chrome.exe'),
    headless: true, args: ['--no-sandbox'],
  });
  const page = await browser.newPage();
  await page.goto(URL, { waitUntil: 'networkidle2', timeout: 30000 });
  await page.waitForSelector('.mw-parser-output', { timeout: 10000 }).catch(() => {});

  const result = await page.evaluate(() => {
    // Try multiple selectors
    const selectors = [
      '#mw-content-text .mw-parser-output > p',
      '.mw-content-ltr p',
      '#bodyContent p',
    ];
    for (const sel of selectors) {
      const els = [...document.querySelectorAll(sel)];
      const texts = els.map(e => e.innerText.trim()).filter(t => t.length > 50);
      if (texts.length > 0) return { sel, first: texts[0].slice(0, 300) };
    }
    // Fall back to body text
    return { sel: 'body', first: document.body.innerText.slice(0, 500) };
  });
  console.log('CDP result:', JSON.stringify(result, null, 2));
  await browser.close();
}

// Glazyr — look at more of the peek output for the article body
{
  const c = await createMcpClient({
    command: 'wsl.exe',
    args: ['-d','glazyr-internal','-u','root','--','node','/root/glazyr-mcp/node_modules/@glazyr/mcp/launcher.js'],
  });
  await c.callTool('glazyr_navigate', { url: URL });
  const peek = await c.callTool('glazyr_peek', { full: true });
  const text = peek.content[0].text;
  // Find the article body section — look for paragraph text
  const lines = text.split('\n');
  const bodyStart = lines.findIndex(l => l.includes('In computing') || l.includes('plain text is'));
  console.log('\nGlazyr body region (lines around "In computing"):');
  console.log(lines.slice(Math.max(0, bodyStart - 2), bodyStart + 10).join('\n'));
  console.log('\n...total lines:', lines.length);
  // Find first long text line
  const longLine = lines.find(l => l.trim().length > 100 && !l.includes('->') && !l.includes('['));
  console.log('\nFirst long text line:', longLine?.slice(0, 200));
  await c.close();
}
