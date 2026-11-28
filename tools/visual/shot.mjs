// Small, compressed screenshot of one CharLab view: a few hundred tokens to look at instead of thousands.
//
//   node tools/visual/shot.mjs <view> <out.jpg> [--cam x,y,z,tx,ty,tz] [--size 640x400] [--wait 8000]
//
// Frame just the part you are checking with --cam (e.g. a head: 0,1.65,0.9,0,1.6,0). Default 640x400,
// JPEG quality 70, device scale 1.
import { chromium } from 'playwright';

const [view = 'front', out = 'shot.jpg'] = process.argv.slice(2).filter((a, i, all) => !a.startsWith('--') && !all[i - 1]?.startsWith('--'));
const arg = (k) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const [w, h] = (arg('--size') ?? '640x400').split('x').map(Number);
const url = arg('--url') ?? 'http://localhost:4173';
const cam = arg('--cam');

const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-proxy-server'] });
const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
page.on('pageerror', (e) => console.error('pageerror:', e.message));
await page.goto(`${url}/#charlab?view=${view}${cam ? `&cam=${cam}` : ''}`);
await page.waitForFunction(() => window.__labReady, null, { timeout: 300000, polling: 500 });
await page.waitForTimeout(Number(arg('--wait') ?? 6000));
await page.screenshot({ path: out, type: 'jpeg', quality: 70, timeout: 300000 });
await browser.close();
console.log(out);
