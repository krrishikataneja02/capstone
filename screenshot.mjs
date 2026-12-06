// node screenshot.mjs <url> [label] [WxH]
// Adapted from web creater'/screenshot.mjs. Reuses that project's puppeteer
// install instead of pulling a second copy of Chrome into OneDrive.
import { mkdir, readdir } from 'fs/promises';
import { existsSync } from 'fs';
import { join } from 'path';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const SAVE_DIR = join(__dirname, 'temporary screenshots');

let puppeteer;
try {
  puppeteer = (await import('puppeteer')).default;
} catch {
  puppeteer = createRequire(join(__dirname, "..", "web creater'", 'package.json'))('puppeteer');
}

const url = process.argv[2] || 'http://localhost:3001';
const label = process.argv[3] || '';
const [w, h] = (process.argv[4] || '1440x900').split('x').map(Number);
const mobile = w < 600;

await mkdir(SAVE_DIR, { recursive: true });
const existing = await readdir(SAVE_DIR).catch(() => []);
const nums = existing.map(f => parseInt(f.match(/^screenshot-(\d+)/)?.[1] ?? '0')).filter(n => !isNaN(n));
const n = nums.length ? Math.max(...nums) + 1 : 1;
const savePath = join(SAVE_DIR, label ? `screenshot-${n}-${label}.png` : `screenshot-${n}.png`);

// Prefer the system Chrome over puppeteer's cached Chrome 127.
// Run this from PowerShell/cmd, not Claude Code's Git Bash tool: Chrome launched
// from that shell deadlocks in V8's background JIT on any heavy page (even a bare
// three.js scene), while the same command from PowerShell renders fine.
const SYSTEM_CHROME = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
].filter(Boolean).find(p => existsSync(p));
const browser = await puppeteer.launch({
  headless: 'new',
  executablePath: SYSTEM_CHROME,
  args: ['--no-sandbox', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage();
const logs = [];
page.on('console', m => { if (['error', 'warning'].includes(m.type())) logs.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', e => logs.push(`[pageerror] ${e.message}`));
await page.setViewport({ width: w, height: h, deviceScaleFactor: mobile ? 2 : 1, isMobile: mobile, hasTouch: mobile });
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
// the app sets data-ready once the first frame with all data has rendered
// (software WebGL in headless Chrome is slow, so this can take a while)
await page.waitForSelector('body[data-ready]', { timeout: 150000 }).catch(() => logs.push('[timeout] body[data-ready] never set'));
await new Promise(r => setTimeout(r, 1500));
await page.screenshot({ path: savePath, fullPage: false });
await browser.close();

console.log(`Saved -> ${savePath}`);
if (logs.length) console.log(logs.join('\n'));
