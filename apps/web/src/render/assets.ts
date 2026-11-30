import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { addSketchfabFurniture } from './furnitureSf';
import { cleanModel } from './cleanModel';
import { preloadIdentityTextures } from './faceIdentity';

/**
 * Loads the CC0 model packs once per session (see tools/assets/build.mjs) and hands out clones.
 * GLBs are meshopt-compressed and served with long-lived cache headers + precached by the service worker,
 * so the second visit loads from disk.
 */
export interface AssetLibrary {
  character: GLTF;
  /** Female body on the same skeleton (mesh only; shares the clips). */
  characterF: GLTF | null;
  /** Modelled human bodies (faces, eyes, eyebrows, PBR skin) + hairstyles, same skeleton. */
  humanM: GLTF | null;
  humanF: GLTF | null;
  /** The default bodies on the Anny rig: the fit references themselves (human_<sex>_ref.glb,
   * tools/assets/anny/ref_body.mjs), their underwear painted on. humanM / humanF are these too there. */
  humanRefM?: GLTF | null;
  humanRefF?: GLTF | null;
  /** The 'nude' setting's bodies on the Anny rig: nude 3D references (Sketchfab, CC BY; human_<sex>_nude.glb,
   * under our references' heads: head_swap.mjs, ref_body.mjs --nude). Where a sex has none, its default body. */
  humanNudeM?: GLTF | null;
  humanNudeF?: GLTF | null;
  hair: Map<string, THREE.SkinnedMesh>;
  clips: Map<string, THREE.AnimationClip>;
  weapons: Map<string, THREE.Object3D>;
  melee: Map<string, THREE.Object3D>;
  /** Weapon attachments (suppressors, scopes, grips, stocks, lights). */
  mods: Map<string, THREE.Object3D>;
  props: Map<string, THREE.Object3D>;
  nature: Map<string, THREE.Object3D>;
  /** Worn armour and helmets from licensed models (gear.glb), by id: see gearModels.ts. */
  gear: Map<string, THREE.Object3D>;
  /** Room furniture (beds, sofas, shelves…), front facing +Z, standing on y=0. */
  furniture: Map<string, THREE.Object3D>;
  /** Rigged Sketchfab models, loaded on demand for the clothes and armour taken from them (see rebind.ts fitToRest). */
  bodies: Map<string, GLTF>;
  /** Sketchfab vehicles (render/vehicle.ts normalises them): id → raw root node. */
  vehicles: Map<string, THREE.Object3D>;
}

/**
 * Soldier models that ship in models/bodies/ (CC BY, credited in models/CREDITS.txt). Nobody is drawn as one any
 * more: they are sources of clothes (clothKit.ts) and armour (armorKit.ts), loaded on demand when worn.
 */
export const BODY_IDS = [
  'pmc_a',
  'fsb',
  'pmc_heavy',
  'swat',
  'swat_mc',
  'ukr_a',
  'ukr_b',
  'rus_a',
  'fem_w2',
  'fem_ops',
  'fem_police',
  'fem_jacket',
  'fem_leather',
] as const;
export type BodyId = (typeof BODY_IDS)[number];
/** Rigged models kept only for their clothes (models/bodies/cl_*.glb, see CLOTH_KIT). */
export const CLOTH_SOURCES = ['cl_man', 'cl_civ', 'cl_soldier', 'cl_tim', 'cl_alan', 'cl_orion_f', 'cl_maryjane', 'cl_nancy', 'cl_kelly', 'cl_daren', 'cl_david', 'cl_jamal', 'cl_andrew'] as const;

const BASE = `${import.meta.env.BASE_URL}models/`;
/** Content hash of each model file (vite.config.ts), so a changed gear.glb is never served from an old cache. */
declare const __MODEL_REV__: Record<string, string> | undefined;
const REV: Record<string, string> = typeof __MODEL_REV__ === 'undefined' ? {} : __MODEL_REV__;
export const modelUrl = (file: string) => `${BASE}${file}${REV[file] ? `?v=${REV[file]}` : ''}`;
let pending: Promise<AssetLibrary> | null = null;
let ready: AssetLibrary | null = null;

const bodyLoads = new Map<string, Promise<void>>();
const failedBodies = new Set<string>();

/**
 * Rigged bodies load on demand (all 14 weigh 17 MB): resolves once every id is in `lib.bodies`, or has failed
 * to load, in which case its wearer falls back to the modelled body and outfit.
 */
export function loadBodies(lib: AssetLibrary, ids: Iterable<string | undefined>): Promise<void> {
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const waits: Promise<void>[] = [];
  for (const id of new Set(ids)) {
    if (!id || lib.bodies.has(id) || failedBodies.has(id)) continue;
    let p = bodyLoads.get(id);
    if (!p) {
      p = loader.loadAsync(modelUrl(`bodies/${id}.glb`)).then(
        (g) => {
          cleanModel(g.scene);
          lib.bodies.set(id, g);
        },
        (e) => {
          console.warn(`body ${id} failed to load`, e);
          failedBodies.add(id);
        },
      );
      bodyLoads.set(id, p);
    }
    waits.push(p);
  }
  return Promise.all(waits).then(() => {});
}

/** Whether a character wearing this body can be built now (loaded, failed, or none asked for). */
export const bodySettled = (lib: AssetLibrary, id: string | undefined) => !id || lib.bodies.has(id) || failedBodies.has(id);

export function getAssets(): AssetLibrary | null {
  return ready;
}

/**
 * The base bodies: by default the MPFB2 ones fitted to real scans (human_{m,f}.glb, tools/assets/mpfb-pilot);
 * `?body=ubc` (also after a `#route?`) loads the old Universal Base Characters ones (human_{m,f}_ubc.glb) to compare
 * or roll back.
 */
const HREF = typeof window !== 'undefined' ? window.location.href : '';
/**
 * The Anny bodies on their own MakeHuman rig (116 bones: twist bones, shoulders, jaw, tongue; ours renamed onto it,
 * tools/assets/anny/build_human.mjs) and the clips retargeted to it (character_anny.glb, retarget_clips.mjs): the
 * default. `?skel=ual` (or `?body=ubc`) the MPFB (UBC) bodies on the Quaternius UAL skeleton, to compare or roll back.
 */
export const ANNY_SKELETON = !/[?&](skel=ual|body=ubc)(&|#|$)/.test(HREF);
const HUMAN_SUFFIX = ANNY_SKELETON ? '_anny' : /[?&]body=ubc(&|#|$)/.test(HREF) ? '_ubc' : '';
/** The old UBC bodies are loaded: they have no face identities. */
export const UBC_BODIES = HUMAN_SUFFIX === '_ubc';
/** The sexes with a nude 3D reference body (human_<sex>_nude.glb). */
const NUDE_BODIES: ('m' | 'f')[] = ['m', 'f'];

export function loadAssets(onProgress?: (p: number) => void): Promise<AssetLibrary> {
  if (pending) return pending;
  const manager = new THREE.LoadingManager();
  manager.onProgress = (_url, loaded, total) => onProgress?.(loaded / total);
  const loader = new GLTFLoader(manager).setMeshoptDecoder(MeshoptDecoder);
  const load = (name: string) =>
    loader.loadAsync(modelUrl(`${name}.glb`)).then((g) => {
      cleanModel(g.scene);
      return g;
    });
  const byName = (g: GLTF) => {
    const m = new Map<string, THREE.Object3D>();
    for (const c of g.scene.children) m.set(c.name, c);
    return m;
  };
  pending = Promise.all([load('character'), load('character_f').catch(() => null), load('weapons'), load('melee'), load('props'), load('nature'), load('mods'), ANNY_SKELETON ? null : load(`human_m${HUMAN_SUFFIX}`).catch(() => null), ANNY_SKELETON ? null : load(`human_f${HUMAN_SUFFIX}`).catch(() => null), load('hair').catch(() => null), load('furniture').catch(() => null), load('gear').catch(() => null), load('vehicles').catch(() => null), load('furniture_sf').catch(() => null), HUMAN_SUFFIX ? null : preloadIdentityTextures(), ANNY_SKELETON ? load('character_anny') : null, ANNY_SKELETON ? load('human_m_ref').catch(() => null) : null, ANNY_SKELETON ? load('human_f_ref').catch(() => null) : null, ANNY_SKELETON && NUDE_BODIES.includes('m') ? load('human_m_nude').catch(() => null) : null, ANNY_SKELETON && NUDE_BODIES.includes('f') ? load('human_f_nude').catch(() => null) : null]).then(
    ([character, characterF, weapons, melee, props, nature, mods, humanM, humanF, hairDoc, furniture, gearDoc, vehicleDoc, furnitureSf, , clipDoc, humanRefM, humanRefF, humanNudeM, humanNudeF]) => {
      const hair = new Map<string, THREE.SkinnedMesh>();
      hairDoc?.scene.traverse((o) => {
        const sm = o as THREE.SkinnedMesh;
        if (!sm.isSkinnedMesh) return;
        // Style name is on the scene-level ancestor.
        let p: THREE.Object3D | null = sm;
        while (p && p.parent && p.parent !== hairDoc.scene) p = p.parent;
        if (p && !hair.has(p.name)) hair.set(p.name, sm);
      });
      const clips = new Map<string, THREE.AnimationClip>();
      // (The Anny clips come with their root motion already taken out, in world space.)
      if (clipDoc) for (const c of clipDoc.animations) clips.set(c.name, stripStatic(c));
      else for (const c of character.animations) clips.set(c.name, stripRootMotion(stripStatic(c)));
      for (const g of [weapons, melee, props, nature, mods])
        g.scene.traverse((o) => {
          if ((o as THREE.Mesh).isMesh) o.castShadow = true;
        });
      // The packs are flat-shaded low-poly, so every facet shows. Smooth across shallow angles (rounded
      // barrels, grips, pouches) and keep real edges sharp.
      for (const g of [weapons, melee, props, mods, furniture])
        g?.scene.traverse((o) => {
          const m = o as THREE.Mesh;
          if (m.isMesh && !(m as THREE.SkinnedMesh).isSkinnedMesh) m.geometry = toCreasedNormals(m.geometry, (40 * Math.PI) / 180);
        });
      // (On the Anny skeleton the bodies are ours, the references' (owner, 2026-11-30: Anny's own bodies dropped):
      // the base bodies are those.)
      if (ANNY_SKELETON) {
        humanM = humanRefM;
        humanF = humanRefF;
      }
      ready = { character, characterF, humanM, humanF, humanRefM, humanRefF, humanNudeM, humanNudeF, hair, clips, weapons: byName(weapons), melee: byName(melee), mods: byName(mods), props: byName(props), nature: byName(nature), furniture: furniture ? byName(furniture) : new Map(), gear: gearDoc ? byName(gearDoc) : new Map(), bodies: new Map(), vehicles: vehicleDoc ? byName(vehicleDoc) : new Map() };
      addSketchfabFurniture(ready.furniture, furnitureSf);
      return ready;
    },
  );
  pending.catch(() => (pending = null));
  return pending;
}

/**
 * Every clip keys every bone's position and scale, but only the root and pelvis ever move (the rest hold the rest
 * pose, the scales are 1). Those tracks are dropped: less work per frame, and the bones' own positions and
 * scales are free to change (a body shape could move them) without a clip undoing it.
 */
function stripStatic(clip: THREE.AnimationClip): THREE.AnimationClip {
  clip.tracks = clip.tracks.filter((t) => {
    const dot = t.name.lastIndexOf('.');
    const bone = t.name.slice(0, dot);
    const prop = t.name.slice(dot + 1);
    if (prop === 'scale') return false;
    return prop !== 'position' || bone === 'root' || bone === 'pelvis';
  });
  return clip;
}

/**
 * Root-motion clips (`*_RM`) move the hips forward on their own; the sim already moves the actor. Keep the
 * vertical hump of the pelvis (local Z is up on this rig) but remove the net climb, so a window vault
 * goes up and over and lands back on the ground.
 */
function stripRootMotion(clip: THREE.AnimationClip): THREE.AnimationClip {
  if (!clip.name.endsWith('_RM')) return clip;
  for (const t of clip.tracks) {
    if (t.name !== 'pelvis.position') continue;
    const v = t.values;
    const n = v.length / 3;
    const x0 = v[0]!;
    const y0 = v[1]!;
    const z0 = v[2]!;
    const rise = v[v.length - 1]! - z0;
    for (let i = 0; i < n; i++) {
      v[i * 3] = x0;
      v[i * 3 + 1] = y0;
      v[i * 3 + 2] -= rise * (i / Math.max(1, n - 1));
    }
  }
  return clip;
}
