// The Anny bodies' skin for the 'nude (adults only)' setting: their skin is baked with underwear in it
// (underwear_fill.py), and they have no anatomy meshes. The MPFB bodies (human_<sex>.glb) have both, on another UV
// layout and another shape. Here, in headless three.js (nude_skin.page.js):
//  - the two bodies are lined up by their joints (height piecewise between knee, hip, pelvis, the spine and the
//    neck; x and z by the trunk and legs' extents in each height slice);
//  - every texel of Anny's underwear (grey cloth on the trunk and thighs, grown 5 texels and feathered over 10)
//    takes the MPFB skin at the matching point, tone-matched on a ring of Anny's own skin round it;
//  - the MPFB `anatomy` pieces are carried onto Anny by the same map, with the uv and skin weights of the nearest
//    Anny body vertex (bone names).
// Also the bake's pale halo round the underwear (skin within 40 texels of it, lighter than the skin further out) is
// repainted the same way, in both: the nude map, and the body's own colour map in human_<sex>_anny.glb (run this
// after build_human.mjs; it reads that map, so it is not meant to run twice on the same build).
// Out: models/anny_nude_<sex>.webp (Anny's colour map without the underwear; _n its normal map, _rm its roughness /
// metalness map, there skin's instead of the cloth's) and models/anny_anatomy_<sex>.json,
// loaded by render/annyNude.ts when the setting is 'nude'.
//
//   node tools/assets/anny/nude_skin.mjs f   (and m)
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';
import sharp from 'sharp';

const sex = process.argv[2] === 'm' ? 'm' : 'f';
const repo = path.resolve(new URL('../../..', import.meta.url).pathname);
const models = path.join(repo, 'apps/web/public/models');
const files = { '/anny.glb': path.join(models, `human_${sex}_anny.glb`), '/mpfb.glb': path.join(models, `human_${sex}.glb`), '/page.js': path.join(repo, 'tools/assets/anny/nude_skin.page.js') };
const html = `<!doctype html><meta charset="utf-8"><script type="importmap">{"imports":{"three":"/three/build/three.module.js","three/addons/":"/three/examples/jsm/"}}</script><script type="module" src="/page.js"></script>`;
const server = http.createServer((req, res) => {
  const url = decodeURIComponent(req.url.split('?')[0]);
  if (url === '/') return res.writeHead(200, { 'content-type': 'text/html' }).end(html);
  const f = files[url] ?? (url.startsWith('/three/') ? path.join(repo, 'node_modules/three', url.slice(7)) : null);
  if (!f || !fs.existsSync(f)) return res.writeHead(404).end();
  res.writeHead(200, { 'content-type': f.endsWith('.js') ? 'text/javascript' : 'application/octet-stream' }).end(fs.readFileSync(f));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const browser = await chromium.launch({ args: ['--no-proxy-server'] });
const tab = await browser.newPage();
tab.on('pageerror', (e) => console.error('page:', e.message));
await tab.goto(`http://127.0.0.1:${server.address().port}/`);
await tab.waitForFunction(() => window.__out, null, { timeout: 600000, polling: 1000 });
const out = await tab.evaluate(() => window.__out);
await browser.close();
server.close();

const tex = path.join(models, `anny_nude_${sex}.webp`);
await sharp(Buffer.from(out.png, 'base64')).webp({ quality: 82 }).toFile(tex);
if (out.normal) await sharp(Buffer.from(out.normal, 'base64')).webp({ quality: 90 }).toFile(path.join(models, `anny_nude_${sex}_n.webp`));
if (out.orm) await sharp(Buffer.from(out.orm, 'base64')).webp({ quality: 90 }).toFile(path.join(models, `anny_nude_${sex}_rm.webp`));
// The everyday skin (underwear on) without the bake's pale halo round it: into the body's own colour map.
{
  const { NodeIO } = await import('@gltf-transform/core');
  const { ALL_EXTENSIONS } = await import('@gltf-transform/extensions');
  const { MeshoptDecoder, MeshoptEncoder } = await import('meshoptimizer');
  await MeshoptDecoder.ready;
  await MeshoptEncoder.ready;
  const gio = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
  const doc = await gio.read(files['/anny.glb']);
  const tex = doc.getRoot().listMaterials().find((m) => m.getName() === 'skin').getBaseColorTexture();
  tex.setImage(new Uint8Array(await sharp(Buffer.from(out.dressed, 'base64')).webp({ quality: 82 }).toBuffer())).setMimeType('image/webp');
  await gio.write(files['/anny.glb'], doc);
  console.log(`${files['/anny.glb']}: the halo round the underwear repainted (${out.haloN} texels; skin further out: luminance ${out.Lf})`);
}
const json = path.join(models, `anny_anatomy_${sex}.json`);
fs.writeFileSync(json, JSON.stringify({ pieces: out.pieces }));
console.log(`${sex}: ${out.changed} texels repainted (tone ${out.ratio.join(' ')}), cloth left ${out.left} (off the trunk's triangles ${out.noPos}, no match ${out.noUv}), anatomy ${out.verts.join('+')} vertices`);
console.log(`wrote ${tex} (${(fs.statSync(tex).size / 1024).toFixed(0)} KB), ${json} (${(fs.statSync(json).size / 1024).toFixed(0)} KB)`);
