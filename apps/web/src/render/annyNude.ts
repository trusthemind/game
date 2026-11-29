import * as THREE from 'three';
import { modelUrl } from './assets';

/**
 * The 'nude (adults only)' setting on the Anny bodies (the default ones): their skin is baked with underwear in it
 * and they have no anatomy meshes, so the setting has its own assets (tools/assets/anny/nude_skin.mjs): the colour
 * map without the underwear (models/anny_nude_<sex>.webp) and the MPFB anatomy pieces carried onto Anny
 * (models/anny_anatomy_<sex>.json: raw positions in the Anny body's bind space, its uvs, weights by bone name).
 * Loaded on first use.
 */
export interface AnnyNude {
  /** Colour, normal and roughness / metalness maps (the last two: null if missing). */
  image: HTMLImageElement;
  normal: HTMLImageElement | null;
  rm: HTMLImageElement | null;
  pieces: { name: string; pos: number[]; uv: number[]; bones: string[]; weights: number[]; index: number[] }[];
}

const cache = new Map<'m' | 'f', Promise<AnnyNude | null>>();

export function loadAnnyNude(sex: 'm' | 'f'): Promise<AnnyNude | null> {
  let p = cache.get(sex);
  if (!p) {
    const img = (file: string) =>
      new Promise<HTMLImageElement>((ok, fail) => {
        const im = new Image();
        im.crossOrigin = 'anonymous';
        im.onload = () => ok(im);
        im.onerror = fail;
        im.src = modelUrl(file);
      });
    const json = fetch(modelUrl(`anny_anatomy_${sex}.json`)).then((r) => (r.ok ? r.json() : { pieces: [] }));
    p = Promise.all([img(`anny_nude_${sex}.webp`), img(`anny_nude_${sex}_n.webp`).catch(() => null), img(`anny_nude_${sex}_rm.webp`).catch(() => null), json])
      .then(([image, normal, rm, j]) => ({ image, normal, rm, pieces: (j as { pieces: AnnyNude['pieces'] }).pieces ?? [] }))
      .catch(() => null);
    cache.set(sex, p);
  }
  return p;
}

const maps = new WeakMap<THREE.Texture, THREE.Texture>();
/** A body map's nude version (null image: the map as it is): its own settings (uv transform, wrap, colour space). */
function swap(src: THREE.Texture | null, image: HTMLImageElement | null): THREE.Texture | null {
  if (!src || !image) return src;
  let t = maps.get(src);
  if (!t) {
    t = src.clone();
    // Its own source: a clone shares the original's, and setting the image there swapped the original too.
    t.source = new THREE.Source(image);
    t.needsUpdate = true;
    maps.set(src, t);
  }
  return t;
}

export interface SkinMaps {
  map: THREE.Texture | null;
  normalMap: THREE.Texture | null;
  roughnessMap: THREE.Texture | null;
  metalnessMap: THREE.Texture | null;
}
/** The body's maps as they are, or (n given) without the underwear. */
export function skinMaps(src: THREE.MeshStandardMaterial, n: AnnyNude | null): SkinMaps {
  if (!n) return { map: src.map, normalMap: src.normalMap, roughnessMap: src.roughnessMap, metalnessMap: src.metalnessMap };
  const rm = swap(src.roughnessMap, n.rm);
  return { map: swap(src.map, n.image), normalMap: swap(src.normalMap, n.normal), roughnessMap: rm, metalnessMap: src.metalnessMap === src.roughnessMap ? rm : swap(src.metalnessMap, n.rm) };
}
export function setSkinMaps(m: THREE.MeshStandardMaterial, s: SkinMaps): boolean {
  if (m.map === s.map && m.normalMap === s.normalMap && m.roughnessMap === s.roughnessMap && m.metalnessMap === s.metalnessMap) return false;
  Object.assign(m, s);
  return true;
}

/** An anatomy piece as geometry for the body (skin indices into its skeleton). */
export function anatomyGeometry(piece: AnnyNude['pieces'][number], skeleton: THREE.Skeleton): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(piece.pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(piece.uv, 2));
  const idx = piece.bones.map((n) => Math.max(0, skeleton.bones.findIndex((b) => b.name === n)));
  g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(idx, 4));
  g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(piece.weights, 4));
  g.setIndex(piece.index);
  g.computeVertexNormals();
  return g;
}
