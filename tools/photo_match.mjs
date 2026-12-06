// Render the twin from where a photo was taken, for a side-by-side check against the photo.
//   node tools/photo_match.mjs <jobs.json> [outDir]      (run from PowerShell, not Git Bash: see CLAUDE.md)
// jobs.json: [{ label, x, y, heading, vfov, time "HH:MM", w, h, pitch? }]  (x/y = local metres, heading = compass °)
// Writes <outDir>/match-<label>.png. tools/photo_match_sheet.py puts each next to its photo.
import { readFile, mkdir } from 'fs/promises';
import { existsSync } from 'fs';
import { join } from 'path';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

const root = fileURLToPath(new URL('..', import.meta.url));
let puppeteer;
try { puppeteer = (await import('puppeteer')).default; } catch {
  puppeteer = createRequire(join(root, '..', "web creater'", 'package.json'))('puppeteer');
}
const jobs = JSON.parse(await readFile(process.argv[2], 'utf8'));
const out = process.argv[3] || join(root, '.tmp');
await mkdir(out, { recursive: true });
const chrome = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'].filter(Boolean).find(p => existsSync(p));
const browser = await puppeteer.launch({ headless: 'new', executablePath: chrome, args: ['--no-sandbox', '--ignore-gpu-blocklist'] });
for (const j of jobs) {
  const page = await browser.newPage();
  await page.setViewport({ width: j.w || 1024, height: j.h || 768 });
  await page.goto(`http://localhost:3001/?t=${j.time || '12:30'}&wx=clear`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForSelector('body[data-ready]', { timeout: 150000 }).catch(() => console.log('  (data-ready timeout)'));
  await page.addStyleTag({ content: 'body * { visibility: hidden !important; } canvas { visibility: visible !important; }' });
  await page.evaluate((j) => {
    const { app, ui } = window.__twin;
    const cam = app.camera, ctl = app.controls;
    const eye = 1.6, t = j.heading * Math.PI / 180, pitch = (j.pitch ?? 8) * Math.PI / 180;
    const gy = ui.yAt(j.x, j.y);
    cam.fov = j.vfov; cam.near = 0.3; cam.updateProjectionMatrix();
    cam.position.set(j.x, gy + eye, -j.y);
    const d = 50;
    ctl.minDistance = 0.1;
    ctl.maxPolarAngle = Math.PI;
    ctl.target.set(j.x + d * Math.sin(t) * Math.cos(pitch), gy + eye + d * Math.sin(pitch), -(j.y + d * Math.cos(t) * Math.cos(pitch)));
    ctl.update();
  }, j);
  await new Promise(r => setTimeout(r, 2500));
  const file = join(out, `match-${j.label.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.png`);
  await page.screenshot({ path: file });
  console.log(`${j.label} -> ${file}`);
  await page.close();
}
await browser.close();
