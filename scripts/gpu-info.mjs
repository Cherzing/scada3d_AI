import { chromium } from 'playwright';
import fs from 'node:fs';

const exe = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
].find((p) => fs.existsSync(p));
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--ignore-gpu-blocklist', '--enable-webgl', '--disable-gpu-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
await page.goto('http://127.0.0.1:8787/', { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForSelector('.boot-screen', { state: 'detached', timeout: 240000 });
await page.waitForFunction(() => !!window.__twinDebug, null, { timeout: 120000 });
await page.waitForTimeout(1500);
const info = await page.evaluate(() => {
  const gl = window.__twinDebug.getRenderer().getContext();
  const dbg = gl.getExtension('WEBGL_debug_renderer_info');
  return {
    vendor: dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
    renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
    dpr: window.devicePixelRatio,
    hw: window.__twinDebug.getRenderer().getPixelRatio(),
  };
});
console.log('GPU:', JSON.stringify(info));
await browser.close();
