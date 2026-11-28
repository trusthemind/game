import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { HERO_HEADS } from '@ashfall/engine';
import { modelUrl } from './assets';

export { HERO_HEADS };

/**
 * Hero heads: a hand-finished image-to-3D head and neck (public/models/hero/<id>_bust.glb, tools/assets/hero)
 * worn by one character in place of the body's own head. The bust has no skeleton: it rides the head bone
 * rigidly (no facial animation), so it is for the player's own hero, not for crowds (40k triangles).
 */

/** Below this, measured up from the bust's lowest point, the shoulders go: they would sit inside any top. */
const SHOULDER_CUT = 0.028;

const loads = new Map<string, Promise<THREE.Object3D | null>>();

/**
 * The bust, trimmed under the neck, in metres, facing +Z, base at y = 0; `userData.hero` holds its eye, chin and
 * hair-top heights. Resolves null if it can't be loaded.
 */
export function loadHeroHead(id: string): Promise<THREE.Object3D | null> {
  let p = loads.get(id);
  if (!p) {
    p = new GLTFLoader()
      .setMeshoptDecoder(MeshoptDecoder)
      .loadAsync(modelUrl(`hero/${id}_bust.glb`))
      .then(
        (g) => {
          // Eye and chin heights above the bust's base, measured when it was built (hero_bust.py, node extras).
          let marks: { eyeHeight?: number; chinHeight?: number; height?: number } = {};
          g.scene.traverse((o) => {
            if (typeof o.userData.eyeHeight === 'number') marks = o.userData;
          });
          g.scene.userData.hero = { eye: marks.eyeHeight ?? 0.183, chin: marks.chinHeight ?? 0.079, top: marks.height ?? 0.324 };
          g.scene.updateMatrixWorld(true);
          const cut = new THREE.Box3().setFromObject(g.scene).min.y + SHOULDER_CUT;
          g.scene.traverse((o) => {
            const m = o as THREE.Mesh;
            if (m.isMesh) {
              trimBelow(m, cut);
              lengthenNeck(m, cut);
            }
          });
          return g.scene;
        },
        (e) => {
          console.warn(`hero head ${id} failed to load`, e);
          return null;
        },
      );
    loads.set(id, p);
  }
  return p.then((s) => (s ? s.clone() : null));
}

/** How far the neck's lower edge is drawn down, and over how much of the neck: it reaches into any collar. */
const NECK_REACH = 0.05;
const NECK_BAND = 0.06;

/**
 * Stretch the lowest NECK_BAND of the bust down by up to NECK_REACH (tapering to nothing at the band's top), so the
 * cut edge sits inside a collar instead of floating above it (a body's own neck is not drawn under a hero head).
 */
function lengthenNeck(mesh: THREE.Mesh, cut: number): void {
  // The bust is quantized (normalized int16): moved past its range a vertex would wrap round. Edit it as floats.
  const q = mesh.geometry.attributes.position!;
  const f32 = new Float32Array(q.count * 3);
  for (let i = 0; i < q.count; i++) f32.set([q.getX(i), q.getY(i), q.getZ(i)], i * 3);
  const pos = new THREE.BufferAttribute(f32, 3);
  mesh.geometry.setAttribute('position', pos);
  const toWorld = mesh.matrixWorld;
  const toLocal = mesh.matrixWorld.clone().invert();
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i).applyMatrix4(toWorld);
    const f = 1 - (v.y - cut) / NECK_BAND;
    if (f <= 0) continue;
    v.y -= NECK_REACH * Math.min(1, f);
    v.applyMatrix4(toLocal);
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  pos.needsUpdate = true;
  mesh.geometry.computeBoundingBox();
  mesh.geometry.computeBoundingSphere();
}

/** Drop the triangles that reach below world height `cut`. */
function trimBelow(mesh: THREE.Mesh, cut: number): void {
  const geo = mesh.geometry;
  const pos = geo.attributes.position!;
  const y = new Float32Array(pos.count);
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) y[i] = v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld).y;
  const src = geo.index ? Array.from(geo.index.array) : Array.from({ length: pos.count }, (_, i) => i);
  const keep: number[] = [];
  for (let t = 0; t < src.length; t += 3) if (y[src[t]!]! > cut && y[src[t + 1]!]! > cut && y[src[t + 2]!]! > cut) keep.push(src[t]!, src[t + 1]!, src[t + 2]!);
  geo.setIndex(keep);
}
