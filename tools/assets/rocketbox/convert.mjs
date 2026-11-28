// Microsoft Rocketbox avatar (MIT, https://github.com/microsoft/Microsoft-Rocketbox) -> game body GLB.
//
// The avatars' FBX files carry the mesh, the 3ds Max Biped skeleton (Bip01_*, fingers included) and material names,
// but no texture references (the repo's Unity scripts wire them): each material `<name>` takes
// Textures/<name>_color*.tga and <name>_normal.tga; `*_opacity` materials (hair cards, lashes) are alpha-masked.
// three.js (FBXLoader, TGALoader, GLTFExporter) does the conversion in headless Chromium, gltf-transform the
// packing like the other bodies: colour 1024, normals 512, WebP, meshopt. The skeleton is rebound at load
// (render/rebind.ts maps the Biped names).
//
//   node tools/assets/rocketbox/convert.mjs <avatar dir: Export/<name>.fbx + Textures/> apps/web/public/models/bodies/<id>.glb
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, meshopt, prune, quantize, textureCompress } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';
import sharp from 'sharp';
import { chromium } from 'playwright';

const [srcDir, outPath] = process.argv.slice(2).map((p) => path.resolve(p));
const name = path.basename(srcDir);
const repo = path.resolve(new URL('../../..', import.meta.url).pathname);
const textures = fs.readdirSync(path.join(srcDir, 'Textures')).filter((f) => /\.tga$/i.test(f));

const page = `<!doctype html><html><head><meta charset="utf-8">
<script type="importmap">{"imports":{"three":"/three/build/three.module.js","three/addons/":"/three/examples/jsm/"}}</script></head><body><script type="module">
import * as THREE from 'three';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { TGALoader } from 'three/addons/loaders/TGALoader.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
const tex = ${JSON.stringify(textures)};
const mgr = new THREE.LoadingManager();
const done = new Promise((r) => (mgr.onLoad = r));
const tga = new TGALoader(mgr);
const obj = await new FBXLoader(mgr).loadAsync('/src/Export/${name}.fbx');
const find = (m, kind) => tex.find((t) => t.toLowerCase().startsWith((m + '_' + kind).toLowerCase()));
const used = [];
obj.traverse((o) => {
  if (!o.isMesh) return;
  const mats = (Array.isArray(o.material) ? o.material : [o.material]).map((m) => {
    const mat = new THREE.MeshStandardMaterial({ name: m.name, roughness: 0.8, metalness: 0 });
    const c = find(m.name, 'color');
    const n = find(m.name, 'normal');
    if (c) { mat.map = tga.load('/src/Textures/' + c); mat.map.colorSpace = THREE.SRGBColorSpace; used.push(c); }
    if (n) { mat.normalMap = tga.load('/src/Textures/' + n); used.push(n); }
    if (/opacity/i.test(m.name)) { mat.alphaTest = 0.4; mat.side = THREE.DoubleSide; }
    return mat;
  });
  o.material = Array.isArray(o.material) ? mats : mats[0];
});
await done;
// TGALoader gives DataTextures (rows bottom-up); the exporter draws images on a canvas: hand it canvases, top-down.
const toCanvas = (t) => {
  if (!t || !t.isDataTexture) return t;
  const { data, width, height } = t.image;
  const cv = document.createElement('canvas');
  cv.width = width;
  cv.height = height;
  const img = cv.getContext('2d').createImageData(width, height);
  for (let y = 0; y < height; y++) img.data.set(data.subarray((height - 1 - y) * width * 4, (height - y) * width * 4), y * width * 4);
  cv.getContext('2d').putImageData(img, 0, 0);
  const c = new THREE.CanvasTexture(cv);
  c.colorSpace = t.colorSpace;
  c.flipY = !t.flipY;
  return c;
};
obj.traverse((o) => {
  if (!o.isMesh) return;
  for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
    m.map = toCanvas(m.map);
    m.normalMap = toCanvas(m.normalMap);
  }
});
obj.animations = [];
const glb = await new GLTFExporter().parseAsync(obj, { binary: true, maxTextureSize: 1024, animations: [] });
const b = new Uint8Array(glb); let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
window.__out = { glb: btoa(s), used };
</script></body></html>`;

const types = { '.js': 'text/javascript', '.html': 'text/html', '.fbx': 'application/octet-stream', '.tga': 'application/octet-stream' };
const server = http.createServer((req, res) => {
  const url = decodeURIComponent(req.url.split('?')[0]);
  if (url === '/') return res.writeHead(200, { 'content-type': 'text/html' }).end(page);
  const file = url.startsWith('/src/') ? path.join(srcDir, url.slice(5)) : url.startsWith('/three/') ? path.join(repo, 'node_modules/three', url.slice(7)) : null;
  if (!file || !fs.existsSync(file)) return res.writeHead(404).end();
  res.writeHead(200, { 'content-type': types[path.extname(file)] ?? 'application/octet-stream' }).end(fs.readFileSync(file));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const browser = await chromium.launch({ args: ['--no-proxy-server'] });
const tab = await browser.newPage();
tab.on('pageerror', (e) => console.error('page:', e.message));
await tab.goto(`http://127.0.0.1:${server.address().port}/`);
await tab.waitForFunction(() => window.__out, null, { timeout: 600000, polling: 500 });
const { glb, used } = await tab.evaluate(() => window.__out);
await browser.close();
server.close();
console.log(`${name}: textures ${used.join(', ')}`);

await MeshoptEncoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
const doc = await io.readBinary(Buffer.from(glb, 'base64'));
let tris = 0;
for (const m of doc.getRoot().listMeshes()) for (const p of m.listPrimitives()) tris += (p.getIndices()?.getCount() ?? p.getAttribute('POSITION').getCount()) / 3;
await doc.transform(
  prune(),
  dedup(),
  textureCompress({ encoder: sharp, targetFormat: 'webp', slots: /^normalTexture$/, resize: [512, 512], quality: 85 }),
  textureCompress({ encoder: sharp, targetFormat: 'webp', resize: [1024, 1024], quality: 82 }),
  quantize(),
  meshopt({ encoder: MeshoptEncoder }),
);
fs.mkdirSync(path.dirname(outPath), { recursive: true });
await io.write(outPath, doc);
console.log(`wrote ${outPath}: ${Math.round(tris)} triangles, ${(fs.statSync(outPath).size / 1024).toFixed(0)} KB`);
