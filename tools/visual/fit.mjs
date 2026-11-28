// Numeric fit report for worn and held gear (see apps/web/src/dev/fitMetrics.ts).
// Needs the web app served (npm run build -w apps/web && npx vite preview --port 4173 in apps/web).
//
//   node tools/visual/fit.mjs                 table for everything
//   node tools/visual/fit.mjs --only hat      rows whose piece matches a regex
//   node tools/visual/fit.mjs --bad           only warn/bad rows
//   node tools/visual/fit.mjs --json out.json also write the raw rows
//   node tools/visual/fit.mjs --strict        exit 1 if any row is "bad"
import { writeFileSync } from 'node:fs';
import { chromium } from 'playwright';

const arg = (k) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const url = arg('--url') ?? 'http://localhost:4173';
const only = arg('--only') ? new RegExp(arg('--only')) : null;
const badOnly = process.argv.includes('--bad');

const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-proxy-server'] });
const page = await browser.newPage({ viewport: { width: 320, height: 200 } });
page.on('pageerror', (e) => console.error('pageerror:', e.message));
await page.goto(`${url}/#charlab?view=fit`);
await page.waitForFunction(() => !!window.__fit, null, { timeout: 600000, polling: 1000 });
const { rows } = await page.evaluate(() => window.__fit);
await browser.close();

const shown = rows.filter((r) => (!only || only.test(r.piece)) && (!badOnly || r.verdict !== 'ok'));
const f = (x, w) => (x === undefined ? '' : String(x)).padStart(w);
console.log('verdict who   piece                 verts  in%  maxIn gap50 gap95 far% touch  palm tips handR handL');
for (const r of shown)
  console.log(
    `${r.verdict.padEnd(7)} ${r.who.padEnd(5)} ${r.piece.padEnd(21).slice(0, 21)} ${f(r.verts, 5)} ${f(r.inPct, 4)} ${f(r.maxIn, 5)} ${f(r.gap50, 5)} ${f(r.gap95, 5)} ${f(r.farPct, 4)} ${f(r.touch, 5)} ${f(r.palm, 5)} ${f(r.tips, 4)} ${f(r.handR, 5)} ${f(r.handL, 5)}`,
  );
const count = (v) => rows.filter((r) => r.verdict === v).length;
console.log(`\n${rows.length} pieces: ${count('ok')} ok, ${count('warn')} warn, ${count('bad')} bad`);
if (arg('--json')) writeFileSync(arg('--json'), JSON.stringify(rows, null, 1));
if (process.argv.includes('--strict') && count('bad') > 0) process.exit(1);
