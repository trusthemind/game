import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { CLOTH_KIT } from '../render/clothKit';
import { fitToRest, gltfMeshNames } from '../render/rebind';
import {
  ALL_ITEMS,
  createEquipment,
  generateLoadout,
  Rng,
  type BotArchetype,
  createItem,
  getDef,
  installPart,
  partFits,
  socketTree,
  type Actor,
  type ItemInstance,
} from '@ashfall/engine';
import { BODY_IDS, CLOTH_SOURCES, loadAssets, loadBodies } from '../render/assets';
import { buildGun } from '../render/gunsmith';
import { GEAR_MODEL, wornGear } from '../render/gearModels';
import { assembleGun, loadWeaponParts } from '../render/weaponAssembly';
import { attachSkinned, cloneHuman } from '../render/human';
import { actorLook, CharacterView, lookFor, renderPortrait, SKIN_TONES, type Appearance } from '../render/character';
import { SHAPE_PRESETS, shapeStats } from '../render/bodyShape';
import { FACE_PRESETS } from '@ashfall/engine';
import type { WorldUniforms } from '../render/patches';
import { RandomLooks, StyleGrid } from './RandomLooks';
import { Carousel } from './Carousel';
import { LookCompare, LookGrid } from './LookGrid';
import { HeroView } from './HeroView';
import { loadAssetHair } from '../render/assetHair';

/** Dev-only lineup of characters/outfits/weapons (open /#charlab). Used for visual checks and screenshots. */
/** Fill every empty socket with the first part that fits (rails a part brings get filled too). */
function modAll(it: ItemInstance): void {
  for (let i = 0, t = socketTree(it); i < t.length; i++) {
    const r = t[i]!;
    if (r.part) continue;
    const fit = ALL_ITEMS.find((d) => partFits(d.id, r.socket, r.host.def, it.def));
    if (fit && installPart(it, r.path, createItem(fit.id))) t = socketTree(it);
  }
}

export function CharLab() {
  const view = new URLSearchParams(location.hash.split('?')[1] ?? '').get('view');
  if (view === 'carousel') return <Carousel />;
  if (view === 'lookcompare') return <LookCompare />;
  if (view === 'lookgrid') return <LookGrid />;
  if (view === 'hero') return <HeroView />;
  return view === 'randoms' ? <RandomLooks /> : view === 'hair' || view === 'beards' || view === 'facegrid' || view === 'identities' || view === 'bustgrid' || view === 'skin' ? <StyleGrid /> : <CharLabScene />;
}

function CharLabScene() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let raf = 0;
    const renderer = new THREE.WebGLRenderer({ canvas: ref.current!, antialias: true });
    renderer.setSize(window.innerWidth, window.innerHeight, false);
    renderer.shadowMap.enabled = true;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    const scene = new THREE.Scene();
    // A neutral grey studio (owner, 2026-11-30: the dark green one hid the figures): skin reads true on it.
    scene.background = new THREE.Color(0x8c8f93);
    const cam = new THREE.PerspectiveCamera(35, window.innerWidth / window.innerHeight, 0.1, 100);
    const view = new URLSearchParams(location.hash.split('?')[1] ?? '').get('view') ?? 'front';
    if (view === 'top') {
      cam.position.set(0, 13, 7.5);
      cam.lookAt(0, 0, 0);
    } else {
      cam.position.set(0, 2.0, 9.5);
      cam.lookAt(0, 1.1, 0);
    }
    // Three-point light: a warm key high to the right, a soft fill from the left front (the shadow side not black),
    // a cool rim from behind (the silhouette off the grey), over a light sky/ground bounce.
    scene.add(new THREE.HemisphereLight(0xeef2f6, 0x6a6660, 1.5));
    const sun = new THREE.DirectionalLight(0xfff3e2, 2.6);
    // (Lower than the game's sun: from overhead the brows shadowed the eyes out.)
    sun.position.set(3, 5, 7);
    sun.castShadow = true;
    scene.add(sun);
    const fillL = new THREE.DirectionalLight(0xe8eef8, 1.1);
    fillL.position.set(-5, 3, 5);
    const rimL = new THREE.DirectionalLight(0xdfe8ff, 1.3);
    rimL.position.set(-2, 4, -6);
    scene.add(fillL, rimL);
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(30, 30), new THREE.MeshStandardMaterial({ color: 0x7a7d80, roughness: 0.95 }));
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    scene.add(ground);
    const u: WorldUniforms = {
      uFow: { value: new THREE.DataTexture(new Uint8Array([255, 255, 0, 255]), 1, 1) },
      uMapSize: { value: new THREE.Vector2(1, 1) },
      uPlayer: { value: new THREE.Vector3(0, -100, 0) },
      uFowOn: { value: 0 },
    };
    (u.uFow.value as THREE.DataTexture).needsUpdate = true;
    const cast: {
      look: Appearance;
      eq: string[];
      active: 'primary' | 'secondary' | 'melee';
      speed: number;
      crouch?: boolean;
      modded?: boolean;
      use?: string;
      part?: string;
      reload?: boolean;
      visor?: boolean;
    }[] = [
      { look: lookFor(0, 'npc', 'lena'), eq: ['pm:secondary', 'b_daypack:backpack'], active: 'secondary', speed: 0 },
      { look: lookFor(0, 'npc', 'mykola'), eq: ['mp133:primary'], active: 'primary', speed: 1.4 },
      {
        look: lookFor(3, 'raider'),
        eq: ['m4a1:primary', 'trooper:armor', 'zsh:helmet', 'r_alpha:rig', 'b_pilgrim:backpack'],
        active: 'primary',
        speed: 0,
      },
      { look: lookFor(9, 'scav'), eq: ['ak74m:primary', 'paca:armor', 'r_scav:rig'], active: 'primary', speed: 3.2 },
      { look: lookFor(0, 'npc', 'vera'), eq: ['axe:melee'], active: 'melee', speed: 0 },
      {
        look: lookFor(2, 'boss'),
        eq: ['pkm:primary', 'slick6:armor', 'altyn:helmet', 'b_attack:backpack'],
        active: 'primary',
        speed: 0,
      },
      { look: lookFor(11, 'scav'), eq: ['svd:primary'], active: 'primary', speed: 0, crouch: true },
      { look: lookFor(5, 'infected'), eq: [], active: 'melee', speed: 1.2 },
      { look: lookFor(14, 'scav'), eq: [], active: 'melee', speed: 0 },
      { look: lookFor(15, 'scav'), eq: [], active: 'melee', speed: 1.4 },
    ];
    if (view === 'bodies' || view === 'crowd') {
      // Bots as the raid dresses them (generateLoadout: uniforms, armour, helmets, packs) on their seeded looks
      // and body shapes. `&arch=guard` one archetype (default: scav, raider, guard, boss, three each).
      cast.length = 0;
      const cq = new URLSearchParams(location.hash.split('?')[1] ?? '');
      const only = cq.get('arch');
      const archs = (only ? only.split(',') : ['scav', 'raider', 'guard', 'boss']) as BotArchetype[];
      // `&face=ai_f2&hair=mh_ai_afro`: everyone a woman with that face identity and hairstyle (frame-time A/B).
      const forceFace = cq.get('face');
      const forceHair = cq.get('hair');
      archs.forEach((arch, j) => {
        for (let i = 0; i < (only ? 10 : 3); i++) {
          const seed = j * 100 + i + 7;
          const eq = generateLoadout(arch, new Rng(seed), 2);
          const ids = (Object.entries(eq.slots) as [string, { def: string } | null][]).filter(([sl, it]) => it && sl !== 'secondary' && sl !== 'melee' && sl !== 'secure').map(([sl, it]) => `${it!.def}:${sl}`);
          const lk = actorLook(lookFor(seed, arch), eq);
          const forced: typeof lk = forceFace || forceHair ? { ...lk, sex: 'f' as const, beard: 'none', ...(forceFace ? { faceId: [{ id: forceFace, w: 1 }] } : {}), ...(forceHair ? { hair: forceHair } : {}) } : lk;
          // `&ai=1`: everyone in the AI athletic build on their own shape (frame-time A/B).
          if (cq.get('ai') === '1') forced.shape = { ...SHAPE_PRESETS[forced.sex].average, ...(forced.shape ?? {}), ai: 1 };
          cast.push({ look: forced, eq: ids, active: eq.slots.primary ? 'primary' : 'melee', speed: 0 });
        }
      });
      const span = cast.length * 1.35;
      cam.position.set(0, 2.2, Math.max(9.5, span * 1.25));
      cam.lookAt(0, 1.0, 0);
      // Console handle for close-ups: __bodyCam.position.set(…); __bodyCam.lookAt(…).
      (window as unknown as { __bodyCam: THREE.Camera }).__bodyCam = cam;
    }
    if (view === 'kit') {
      // Each body bare, then in a carrier, helmet and rig. `&ids=m,f` (default: both).
      cast.length = 0;
      // `&kit=gzhel:armor,r_scav:rig` other kit (default: trooper, zsh, r_alpha); `&bare=0` leaves the bare ones out.
      const q = new URLSearchParams(location.hash.split('?')[1] ?? '');
      const only = q.get('ids');
      const kit = (q.get('kit') ?? 'trooper:armor,zsh:helmet,r_alpha:rig').split(',').filter(Boolean);
      for (const id of only ? only.split(',') : ['m', 'f']) {
        const look = { ...lookFor(3, 'raider'), sex: id === 'f' ? ('f' as const) : ('m' as const) };
        if (q.get('bare') !== '0') cast.push({ look, eq: ['ak74m:primary'], active: 'primary', speed: 0 });
        cast.push({ look, eq: ['ak74m:primary', ...kit], active: 'primary', speed: 0 });
      }
      cam.position.set(0, 1.75, Math.max(4.5, cast.length * 0.9));
      cam.lookAt(0, 1.3, 0);
      (window as unknown as { __bodyCam: THREE.Camera }).__bodyCam = cam;
    }
    if (view === 'wear') {
      // Real clothes (clothKit.ts) fitted to our own bodies: outfits from the items, men and women.
      cast.length = 0;
      const outfits: [string, ...string[]][] = [
        ['m', 'c_bomber', 'c_trousers', 'c_shoes'],
        ['m', 'c_knit', 'c_work_pants', 'c_tall_boots', 'c_green_cap'],
        ['m', 'c_acu_shirt', 'c_acu_pants', 'c_combat_boots', 'c_patrol_cap'],
        ['m', 'c_smock', 'c_flora_pants', 'c_kirza', 'c_balaclava'],
        ['m', 'c_kitel', 'c_officer_pants', 'c_officer_boots'],
        ['f', 'c_survivor_top', 'c_kneepad_pants', 'c_survivor_boots'],
        ['f', 'c_police_shirt', 'c_police_pants', 'c_police_shoes'],
        ['m', 'c_knit', 'c_ripped_jeans', 'c_sneakers'],
        ['f', 'c_bomber', 'c_desert_pants', 'c_desert_boots', 'c_balaclava_tan'],
        ['f', 'c_crop_top', 'c_denim_shorts', 'c_hiking_boots'],
        ['f', 'c_tank_gloves', 'c_khaki_trousers', 'c_lace_boots'],
        ['m', 'c_leather_jacket', 'c_dark_jeans', 'c_lace_boots', 'c_baseball_cap'],
        ['m', 'c_white_shirt', 'c_dark_jeans', 'c_white_sneakers'],
        ['m'],
      ];
      // `&gun=ak74m`: everyone aiming it, to see the clothes with the arms up. `&fits=m:c_a,c_b;f:c_c` other outfits.
      // `&speed=1.4`: walking (3.2 running).
      const wq = new URLSearchParams(location.hash.split('?')[1] ?? '');
      const gun = wq.get('gun');
      const fits = wq.get('fits');
      if (fits) outfits.splice(0, outfits.length, ...fits.split(';').map((f) => [f.split(':')[0]!, ...(f.split(':')[1] ?? '').split(',').filter(Boolean)] as [string, ...string[]]));
      outfits.forEach(([sex, ...ids], i) => {
        const base = lookFor(i + 60, 'scav');
        const eq = [...ids.map((id) => `${id}:${getDef(id).clothing!.slot}`), ...(gun ? [`${gun}:primary`] : [])];
        cast.push({ look: { ...base, sex: sex as 'm' | 'f', hair: sex === 'f' ? 'ponytail' : base.hair, hat: null, clothed: true }, eq, active: gun ? 'primary' : 'melee', speed: +(wq.get('speed') ?? 0) });
      });
      cam.position.set(0, 1.5, 10);
      cam.lookAt(0, 1.0, 0);
      (window as unknown as { __bodyCam: THREE.Camera }).__bodyCam = cam;
    }
    if (view === 'headwear') {
      // Hair and beards under headwear: each look bare, in a cap, a helmet and a balaclava.
      // `&looks=m:afro:full,f:wavy:none` (sex:hair:beard), `&helmet=altyn` another helmet.
      cast.length = 0;
      const hq = new URLSearchParams(location.hash.split('?')[1] ?? '');
      const looks = (hq.get('looks') ?? 'm:afro:full,f:wavy:none,f:ponytail:none').split(',').map((l) => l.split(':'));
      const heads = ['', 'c_green_cap:hat', `${hq.get('helmet') ?? 'zsh'}:helmet`, 'c_balaclava:hat'];
      for (const [sex, hair, beard] of looks)
        for (const h of heads)
          cast.push({
            look: { ...lookFor(61, 'scav'), sex: sex === 'f' ? 'f' : 'm', hair: hair!, beard: beard ?? 'none', hat: null, clothed: true },
            eq: ['c_knit:top', 'c_trousers:pants', 'c_shoes:boots', ...(h ? [h] : [])],
            active: 'melee',
            speed: 0,
          });
      cam.position.set(0, 2.0, 6.5);
      cam.lookAt(0, 1.45, 0);
      (window as unknown as { __bodyCam: THREE.Camera }).__bodyCam = cam;
    }
    if (view === 'armor') {
      // Every body armour and rig (armorKit.ts) on the same body in the same clothes, so the fit of each piece
      // can be compared: `&ids=trooper,paca` picks some, `&sex=f` a woman, `&top=c_bomber` other clothes,
      // `&gun=ak74m` aiming.
      cast.length = 0;
      const q = new URLSearchParams(location.hash.split('?')[1] ?? '');
      const ids = (q.get('ids') ?? 'paca,6b23,trooper,pc_tan,gzhel,slick6,r_scav,r_mbss,r_alpha,r_bank').split(',');
      const sex = q.get('sex') === 'f' ? 'f' : 'm';
      const top = q.get('top') ?? 'c_knit';
      const bottoms = [top, 'c_trousers', 'c_shoes'];
      ids.forEach((id, i) => {
        const base = lookFor(60, 'scav');
        const cat = getDef(id).category;
        const slot = cat === 'helmet' || cat === 'rig' || cat === 'backpack' ? cat : 'armor';
        // `&with=trooper,r_alpha`: more kit on each (armour and a rig under a backpack).
        const more = (q.get('with') ?? '').split(',').filter(Boolean).map((w) => {
          const c = getDef(w).category;
          return `${w}:${c === 'helmet' || c === 'rig' || c === 'backpack' ? c : 'armor'}`;
        });
        // `&gun=ak74m`: aiming it (arms up: shoulder guards and side panels against the arms).
        const gun = q.get('gun');
        const eq = [...bottoms.map((c) => `${c}:${getDef(c).clothing!.slot}`), `${id}:${slot}`, ...more, ...(slot === 'armor' ? ['ssh36:helmet'] : []), ...(gun ? [`${gun}:primary`] : [])];
        cast.push({ look: { ...base, sex, hat: null, clothed: true }, eq, active: gun ? 'primary' : 'melee', speed: 0 });
        void i;
      });
      cam.position.set(0, 1.45, Math.max(3.2, ids.length * 0.7));
      cam.lookAt(0, 1.1, 0);
      (window as unknown as { __bodyCam: THREE.Camera }).__bodyCam = cam;
    }
    if (view === 'shapes') {
      // Body shapes (bodyShape.ts): the same clothes and armour on every preset, fitted once to the neutral body and
      // displaced with it. `&sex=f`, `&armor=0` without the vest, `&top=c_knit` other clothes, `&gun=ak74m` aiming.
      cast.length = 0;
      const q = new URLSearchParams(location.hash.split('?')[1] ?? '');
      const sex: 'm' | 'f' = q.get('sex') === 'f' ? 'f' : 'm';
      const presets = SHAPE_PRESETS[sex];
      const gun = q.get('gun');
      // `&wear=c_mil_suit,c_combat_boots` exactly these clothes (`&wear=` nothing: the bare body).
      const wearIds = q.has('wear') ? q.get('wear')!.split(',').filter(Boolean) : [q.get('top') ?? 'c_bomber', 'c_trousers', 'c_shoes'];
      const wear = wearIds.map((c) => `${c}:${getDef(c).clothing!.slot}`);
      // `&eq=b_attack:backpack,ssh68:helmet` more kit (rigid gear rides on the shaped body).
      const kit = [...(q.get('armor') === '0' ? [] : ['trooper:armor']), ...(q.get('eq') ?? '').split(',').filter(Boolean)];
      // `&presets=average,ai_athletic` just those builds.
      // (`ai_athletic@0.5`: that preset with the AI build at 0.5)
      const names = q.get('presets')?.split(',').filter((n) => presets[n.split('@')[0]!]) ?? Object.keys(presets);
      for (const name of names) {
        const base = lookFor(61, 'scav');
        const [pn, aw] = name.split('@');
        const shape = aw ? { ...presets[pn!]!, ai: +aw } : presets[pn!]!;
        // `&hair=bald` another hairstyle, `&fid=ai_f2` a face identity (`&fid=` none), `&beard=none`.
        const fid = q.get('fid');
        const look = {
          ...base, sex, hair: (q.get('hair') ?? (sex === 'f' ? 'ponytail' : 'messy')) as never, hat: null, clothed: true, shape,
          ...(fid !== null ? { faceId: fid ? [{ id: fid, w: 1 }] : undefined } : {}),
          ...(q.get('beard') ? { beard: q.get('beard')! } : {}),
          // `&fshape=hawk` a face preset (Customize → Face → Overall; `&face=` is the facing)
          ...(q.get('fshape') && FACE_PRESETS[q.get('fshape')!] ? { face: FACE_PRESETS[q.get('fshape')!]! } : {}),
          // `&skin=0xf0c8a0` another skin tone
          ...(q.get('skin') ? { skin: Number(q.get('skin')) } : {}),
          // `&hc=0xd9ccb0` hair colour
          ...(q.get('hc') ? { hairColor: Number(q.get('hc')) } : {}),
          // `&hero=elin` a hero head (render/heroHead.ts)
          ...(q.get('hero') ? { hero: q.get('hero')! } : {}),
          ...(q.get('model') ? { model: q.get('model')! } : {}),
        };
        // `&speed=1.4` walking, `&crouch=1` crouched.
        cast.push({ look, eq: [...wear, ...kit, ...(gun ? [`${gun}:primary`] : [])], active: gun ? 'primary' : 'melee', speed: +(q.get('speed') ?? 0), crouch: q.get('crouch') === '1' });
      }
      cam.position.set(0, 1.45, Math.max(3.4, cast.length * 0.8));
      cam.lookAt(0, 1.0, 0);
      (window as unknown as { __bodyCam: THREE.Camera }).__bodyCam = cam;
      (window as unknown as { __shapeStats: unknown }).__shapeStats = shapeStats;
    }
    if (view === 'helmets') {
      // Every helmet on one head, close up: `&sex=f`, `&ids=altyn,zsh`, `&face=<FACE_PRESETS name>`,
      // `&shape=<SHAPE_PRESETS name>`, `&visor=1` faceplates down, `&hair=`, `&fid=` (identity). `__look(i, 'front'|'side'|'top', 0.7, 'head')`.
      cast.length = 0;
      const q = new URLSearchParams(location.hash.split('?')[1] ?? '');
      const sex: 'm' | 'f' = q.get('sex') === 'f' ? 'f' : 'm';
      const ids = (q.get('ids') ?? 'altyn,ssh68,ssh36,h_kevlar,h_fast,h_fast_headset,zsh').split(',');
      const face = q.get('face');
      const shape = SHAPE_PRESETS[sex][q.get('shape') ?? 'average'];
      // `&built=1`: the built helmets (gear3d.ts), as when gear.glb failed to load.
      if (q.get('built') === '1') for (const id of ids) delete GEAR_MODEL[id];
      // `&faces=hawk,broad,round`: the first helmet on each of these faces instead.
      const faces = q.get('faces')?.split(',');
      for (const [id, fc] of faces ? faces.map((f) => [ids[0]!, f] as const) : ids.map((id) => [id, face] as const)) {
        const look = {
          // `&hair=` a hairstyle (asset hair: mh_*), `&fid=` a face identity (MPFB bodies).
          ...lookFor(61, 'scav'), sex, hair: (q.get('hair') ?? (sex === 'f' ? 'bob' : 'buzz')) as never, beard: 'none', hat: null, clothed: true, shape,
          ...(q.get('fid') ? { faceId: [{ id: q.get('fid')!, w: 1 }] } : {}),
          ...(fc && FACE_PRESETS[fc] ? { face: FACE_PRESETS[fc] } : {}),
        };
        cast.push({ look, eq: ['c_bomber:top', 'c_trousers:pants', 'c_shoes:boots', `${id}:helmet`], active: 'melee', speed: 0, visor: q.get('visor') === '1' });
      }
      cam.position.set(0, 1.62, 3.2);
      cam.lookAt(0, 1.6, 0);
      (window as unknown as { __bodyCam: THREE.Camera }).__bodyCam = cam;
    }
    if (view === 'faceshapes') {
      // Faces (shape.ts FACE_PRESETS) side by side, bare-headed, close up: `&sex=f`, `&eq=altyn:helmet` headwear.
      cast.length = 0;
      const q = new URLSearchParams(location.hash.split('?')[1] ?? '');
      const sex: 'm' | 'f' = q.get('sex') === 'f' ? 'f' : 'm';
      for (const name of Object.keys(FACE_PRESETS)) {
        const look = { ...lookFor(61, 'scav'), sex, hair: sex === 'f' ? ('bob' as const) : ('buzz' as const), beard: 'none', hat: null, clothed: true, shape: SHAPE_PRESETS[sex].average, face: FACE_PRESETS[name] };
        cast.push({ look, eq: ['c_bomber:top', 'c_trousers:pants', 'c_shoes:boots', ...(q.get('eq') ?? '').split(',').filter(Boolean)], active: 'melee', speed: 0 });
      }
      cam.position.set(0, 1.62, 2.6);
      cam.lookAt(0, 1.6, 0);
      (window as unknown as { __bodyCam: THREE.Camera }).__bodyCam = cam;
    }
    if (view === 'archetypes') {
      // The eight attractive face types (shape.ts adventurer..stalwart), each as its type is described (skin, hair,
      // beard), bare-headed: women then men. For `__sheet(['front','side'], 0.62, 300)` close-ups.
      cast.length = 0;
      const T: [string, 'm' | 'f', number, string, string, number][] = [
        ['adventurer', 'f', 1, 'ponytail', 'none', 0x3a2416], ['glamour', 'f', 0, 'wavy', 'none', 0x8a5a2b], ['statuesque', 'f', 4, 'curlylong', 'none', 0x140e0a], ['elegant', 'f', 0, 'lowbun', 'none', 0x2a1a10],
        ['hero', 'm', 1, 'short', 'stubble', 0x2a1a10], ['chiseled', 'm', 0, 'slick', 'stubble', 0x3a2416], ['brawny', 'm', 2, 'messy', 'full', 0x4a2e1a], ['stalwart', 'm', 4, 'fade', 'scruff', 0x140e0a],
      ];
      for (const [face, sex, skin, hair, beard, hairColor] of T) {
        const look = { ...lookFor(61, 'scav'), sex, skin: SKIN_TONES[skin]!, hair, hairColor, beard, hat: null, clothed: true, shape: SHAPE_PRESETS[sex].average, face: FACE_PRESETS[face] } as Appearance;
        cast.push({ look, eq: ['c_bomber:top', 'c_trousers:pants', 'c_shoes:boots'], active: 'melee', speed: 0 });
      }
      cam.position.set(0, 1.62, 6);
      cam.lookAt(0, 1.2, 0);
    }
    if (view === 'gestures') {
      // Reloads and treatment by hand, looping: AK, pistol, pump gun; dressing an arm, a leg, splint, injector.
      cast.length = 0;
      const base = (i: number) => ({ ...lookFor(i + 3, 'raider'), sex: 'm' as const });
      cast.push({ look: base(0), eq: ['ak74m:primary'], active: 'primary', speed: 0, reload: true });
      cast.push({ look: base(1), eq: ['pm:secondary'], active: 'secondary', speed: 0, reload: true });
      cast.push({ look: base(2), eq: ['mp133:primary'], active: 'primary', speed: 0, reload: true });
      cast.push({ look: base(3), eq: [], active: 'melee', speed: 0, use: 'bandage', part: 'leftArm' });
      cast.push({ look: base(4), eq: [], active: 'melee', speed: 0, use: 'esmarch', part: 'rightLeg' });
      cast.push({ look: base(5), eq: [], active: 'melee', speed: 0, use: 'splint', part: 'leftLeg' });
      cast.push({ look: base(6), eq: [], active: 'melee', speed: 0, use: 'morphine', part: 'thorax' });
      cam.position.set(0, 2.6, 7.5);
      cam.lookAt(0, 1.0, 0);
      // Console handle: __gest.u = 0.4 pins the phase (null runs the loop); __gest.look(i, 'front'|'side'|'top') frames one actor.
      (window as unknown as { __gest: { u: number | null; solo: number | null; [k: string]: unknown } }).__gest = {
        u: null,
        views: () => views,
        solo: null as number | null,
        look(i: number, from: 'front' | 'left' | 'right' | 'top' | 'back' | 'game' | 'gameback' = 'front', dist = 1.6, y = 0.95) {
          this.solo = i;
          const p = views[i]!.v.root.position;
          const [x, z] = [p.x, p.z];
          // The cast faces +z: 'left' / 'right' are the actor's own sides, seen from the front quarter.
          if (from === 'front') cam.position.set(x, y + 0.35, z + dist);
          if (from === 'back') cam.position.set(x, y + 0.45, z - dist);
          if (from === 'left') cam.position.set(x + dist * 0.8, y + 0.3, z + dist * 0.6);
          if (from === 'right') cam.position.set(x - dist * 0.8, y + 0.3, z + dist * 0.6);
          if (from === 'top') cam.position.set(x, y + dist, z + dist * 0.45);
          // The raid camera's pitch (19 up, 11.5 back), facing the actor or from behind.
          if (from === 'game') cam.position.set(x, y + dist * 0.855, z + dist * 0.518);
          if (from === 'gameback') cam.position.set(x, y + dist * 0.855, z - dist * 0.518);
          cam.lookAt(x, y, z);
        },
      };
      const fill = new THREE.DirectionalLight(0xffffff, 1.6);
      fill.position.set(0, 3, 8);
      scene.add(fill);
    }
    if (view === 'gear') {
      // Close-up of worn kit: every helmet / armour / rig / backpack on someone.
      cast.length = 0;
      const kits = [
        ['ak74m:primary', 'paca:armor', 'ssh68:helmet', 'r_scav:rig', 'b_sling:backpack'],
        ['m4a1:primary', 'trooper:armor', 'zsh:helmet', 'r_alpha:rig', 'b_pilgrim:backpack'],
        ['pkm:primary', 'slick6:armor', 'altyn:helmet', 'b_attack:backpack'],
        ['akm:primary', '6b23:armor', 'r_bank:rig', 'b_daypack:backpack'],
        ['svd:primary', 'gzhel:armor', 'r_mbss:rig'],
      ];
      kits.forEach((eq, i) =>
        cast.push({ look: lookFor(i + 3, i % 2 ? 'raider' : 'scav'), eq, active: 'primary', speed: 0 }),
      );
      cam.position.set(0, 1.9, 5.2);
      cam.lookAt(0, 1.2, 0);
    }
    if (view === 'hats') {
      // Headwear and prints up close.
      cast.length = 0;
      const hats: [string, number, string][] = [
        ['beanie', 0x1e1e1e, 'stripes'],
        ['cap', 0x2f3b2a, 'plaid'],
        ['ushanka', 0x3b3f46, 'plain'],
        ['bandana', 0x6a1f1c, 'stripes'],
        ['beanie', 0x5a3a24, 'woodland'],
      ];
      hats.forEach(([hat, hatColor, pat], i) =>
        cast.push({
          look: {
            ...lookFor(i + 80, 'scav'),
            hat: hat as never,
            hatColor,
            topPattern: pat as never,
            ...(pat === 'stripes' ? { top: 0x1d2c5a, accent: 0xe8e8e0 } : {}),
          },
          eq: [],
          active: 'melee',
          speed: 0,
        }),
      );
      cam.position.set(0, 1.6, 2.9);
      cam.lookAt(0, 1.35, 0);
    }
    if (view === 'treat') {
      // Treating wounds: kneeling surgery, wrapping, injecting, drinking, and bandaging on the move.
      cast.length = 0;
      ['surv12', 'ifak', 'splint', 'morphine', 'water', 'bandage'].forEach((id, i) =>
        cast.push({
          look: lookFor(i + 90, 'scav'),
          eq: ['ak74m:primary'],
          active: 'primary',
          speed: i === 5 ? 0.8 : 0,
          use: id,
        }),
      );
      cam.position.set(0, 1.7, 5.2);
      cam.lookAt(0, 0.9, 0);
    }
    if (view === 'melee' || view === 'melee2') {
      // Every melee weapon in a hand, to check the grip.
      cast.length = 0;
      const ids =
        view === 'melee'
          ? ['knife', 'bayonet', 'karambit', 'cleaver', 'machete', 'kukri', 'hatchet']
          : ['tomahawk', 'axe', 'sledge', 'crowbar', 'bat', 'shovel', 'rebar'];
      ids.forEach((id, i) =>
        cast.push({ look: lookFor(i + 60, 'scav'), eq: [`${id}:melee`], active: 'melee', speed: 0 }),
      );
      cam.position.set(0, 1.55, 4.6);
      cam.lookAt(0, 1.1, 0);
    }
    if (view === 'strafe' || view === 'strafetop') {
      // Everyone aims at the camera while walking forward / right / left / back / diagonal.
      cast.length = 0;
      for (let i = 0; i < 5; i++)
        cast.push({ look: lookFor(i + 40, 'scav'), eq: ['ak74m:primary'], active: 'primary', speed: 0 });
      if (view === 'strafetop') cam.position.set(0, 7, 1.2);
      else cam.position.set(0, 2.6, 6.5);
      cam.lookAt(0, 0.9, 0);
    }
    if (view === 'guns') {
      const ids = ALL_ITEMS.filter((d) => d.weapon).map((d) => d.id);
      cast.length = 0;
      ids.forEach((id, i) => {
        const sec = getDef(id).weapon!.cls === 'pistol' || id === 'toz';
        cast.push({
          look: lookFor(i + 20, 'scav'),
          eq: [`${id}:${sec ? 'secondary' : 'primary'}`],
          active: sec ? 'secondary' : 'primary',
          speed: 0,
          modded: i % 2 === 1,
        });
      });
      cam.position.set(0, 1.6, 26);
      cam.lookAt(0, 1.0, 0);
    }
    const views: { v: CharacterView; a: Actor }[] = [];
    const mixers: THREE.AnimationMixer[] = [];
    loadAssets().then(async (lib) => {
      await loadBodies(lib, [...BODY_IDS, ...CLOTH_SOURCES]);
      await loadAssetHair();
      if (view === 'gearlab') {
        // Raw armour / helmet models from gear.glb, each scaled into a 0.6 m box, as exported (to check which way
        // they face): +X is right, +Z towards the camera. `&ids=altyn,fast` picks some.
        cast.length = 0;
        const q = new URLSearchParams(location.hash.split('?')[1] ?? '');
        const only = q.get('ids');
        // `&items=1`: every item's model as it's worn (turned, one piece of a pack), front should face the camera.
        const items = q.get('items');
        const ids = items && !only ? Object.keys(GEAR_MODEL) : only ? only.split(',') : [...lib.gear.keys()];
        // `&turn=1.57`: all of them turned about Y (radians), to see their sides.
        const spin = Number(q.get('turn') ?? 0);
        (window as unknown as { __gearIds: string[] }).__gearIds = ids;
        ids.forEach((id, i) => {
          const src = items ? wornGear(lib, id) : lib.gear.get(id);
          if (!src) return;
          const o = items ? src : src.clone(true);
          const wrap = new THREE.Group();
          wrap.add(o);
          const b = new THREE.Box3().setFromObject(o);
          const sz = b.getSize(new THREE.Vector3());
          const k = 0.6 / Math.max(sz.x, sz.y, sz.z);
          o.position.sub(b.getCenter(new THREE.Vector3()));
          wrap.scale.setScalar(k);
          wrap.rotation.y = spin;
          wrap.position.set((i - (ids.length - 1) / 2) * 0.8, 0.5, 0);
          scene.add(wrap);
          const ax = new THREE.AxesHelper(0.45);
          ax.position.copy(wrap.position);
          scene.add(ax);
        });
        cam.position.set(0, 1.4, Math.max(3, ids.length * 0.75));
        cam.lookAt(0, 0.5, 0);
        scene.add(new THREE.AmbientLight(0xffffff, 1.2));
        (window as unknown as { __bodyCam: THREE.Camera }).__bodyCam = cam;
      }
      if (view === 'humans') {
        cast.length = 0;
        const styles = [...lib.hair.keys()].filter((k) => k.startsWith('Hair_'));
        let i = 0;
        for (const sex of ['m', 'f'] as const)
          for (const st of styles) {
            const h = cloneHuman(lib, sex);
            if (!h) continue;
            const hair = lib.hair.get(st);
            if (hair) attachSkinned(hair, h.body);
            h.model.position.set(-6 + i * 1.0, 0, 0);
            scene.add(h.model);
            const mixer = new THREE.AnimationMixer(h.model);
            mixer.clipAction(lib.clips.get('Idle_Loop')!).play();
            mixers.push(mixer);
            i++;
          }
        cam.position.set(0, 1.5, 7);
        cam.lookAt(0, 1.2, 0);
      }
      if (view === 'mpfbbase') {
        // MPFB base bodies (tools/assets/mpfb-pilot: build_base.py + fix_skeleton.mjs, copied to public/_wtmp) next to
        // ours, front and 3/4, on our clips. `&sex=f`, `&anatomy=1` (nude: CC0 anatomy group, both sexes), `&underwear=1`,
        // `&solo=1`, `&clip=Walk_Loop`,
        // `&wear=c_bomber` (a CLOTH_KIT piece fitted with fitToRest onto both).
        cast.length = 0;
        const q = new URLSearchParams(location.hash.split('?')[1] ?? '');
        const sex = q.get('sex') === 'f' ? 'f' : 'm';
        const base = lib.clips.get(q.get('clip') ?? 'Idle_Loop')!;
        const kit = q.get('wear') ? CLOTH_KIT[q.get('wear')!] : undefined;
        const g = await new GLTFLoader().loadAsync(`${import.meta.env.BASE_URL}_wtmp/human_${sex}_mpfb.glb?r=${Date.now()}`);
        const charPelvis = cloneHuman(lib, sex)!.body.skeleton.getBoneByName('pelvis')!.position.length();
        const out: Record<string, unknown> = {};
        let i = 0;
        for (const turn of [0, -Math.PI / 4])
          for (const which of ['ours', 'mpfb'] as const) {
            let model: THREE.Object3D;
            let body: THREE.SkinnedMesh;
            if (which === 'ours') {
              const h = cloneHuman(lib, sex)!;
              model = h.model;
              body = h.body;
            } else {
              model = SkeletonUtils.clone(g.scene);
              model.traverse((o) => {
                if (o.name === 'anatomy') o.visible = q.get('anatomy') === '1';
                if (o.name === 'underwear') o.visible = q.get('underwear') === '1';
                if (q.get('hide')?.split(',').includes(o.name)) o.visible = false;
              });
              body = model.getObjectByName('body') as THREE.SkinnedMesh;
            }
            model.traverse((o) => (o.castShadow = true));
            // The clips key the pelvis's position for our body's hip height: scale it to this one's (ours: k = 1).
            const pel = body.skeleton.getBoneByName('pelvis')!;
            const k = pel.position.length() / charPelvis;
            const clip = base.clone();
            for (const t of clip.tracks) if (t.name === 'pelvis.position') t.values = t.values.map((v) => v * k);
            if (kit && i < 2) {
              const src = lib.bodies.get(kit.body);
              const re = new RegExp(kit.part, 'i');
              try {
                const fitted = src ? fitToRest(src.scene, gltfMeshNames(src as never), src.animations[0], model, body.skeleton.bones, (m) => m, (n) => re.test(n), `${kit.body}|${kit.part}|lab-${which}-${sex}`, false, kit.open ? 0.003 : 0) : [];
                out[`wear_${which}`] = fitted.length;
              } catch (e) {
                out[`wear_${which}`] = String(e);
              }
            }
            model.rotation.y = turn;
            model.userData.mpfbLab = true;
            model.position.set((i - 1.5) * 0.85, 0, 0);
            scene.add(model);
            const mixer = new THREE.AnimationMixer(model);
            mixer.clipAction(clip).play();
            mixers.push(mixer);
            out[`${which}${i}`] = { pelvisK: +k.toFixed(3), bones: body.skeleton.bones.length, missing: clip.tracks.filter((t) => !body.skeleton.getBoneByName(t.name.split('.')[0]!)).map((t) => t.name) };
            i++;
          }
        (window as unknown as { __mpfb: unknown }).__mpfb = out;
        cam.position.set(0, 1.15, 6.8);
        cam.lookAt(0, 0.95, 0);
        // `&solo=1`: frame only the front-facing MPFB body (e.g. to check the `anatomy` / `underwear` groups).
        if (q.get('solo') === '1') {
          cam.position.set(-0.425, 0.95, 2.6);
          cam.lookAt(-0.425, 0.85, 0);
        }
        // `&head=1`: head close-up (the Customize-screen distance) of the front MPFB body, or with `&solo` off, of
        // ours and the MPFB body side by side.
        if (q.get('head') === '1') {
          scene.updateMatrixWorld(true);
          const front = scene.children.filter((o) => o.userData.mpfbLab).slice(0, 2);
          const ys = front.map((m) => {
            const b = (m.getObjectByName('body') as THREE.SkinnedMesh | undefined)?.skeleton.getBoneByName('Head');
            return b ? b.getWorldPosition(new THREE.Vector3()).y + 0.06 : 1.64;
          });
          const y = Math.max(...ys);
          const x = q.get('solo') === '1' ? -0.425 : -0.85;
          const yy = q.get('solo') === '1' ? y - 0.07 : y;
          cam.position.set(x, yy + 0.03, +(q.get('dist') ?? (q.get('solo') === '1' ? 0.8 : 1.45)));
          cam.lookAt(x, yy, 0);
        }
      }
      if (view === 'faces') {
        cast.length = 0;
        let i = 0;
        for (const sex of ['m', 'f'] as const)
          for (const st of sex === 'm'
            ? ['Hair_SimpleParted', 'Hair_Buzzed', 'Hair_Beard']
            : ['Hair_Long', 'Hair_Buns', 'Hair_BuzzedFemale']) {
            const h = cloneHuman(lib, sex)!;
            attachSkinned(lib.hair.get(st)!, h.body);
            if (st === 'Hair_Beard') attachSkinned(lib.hair.get('Hair_SimpleParted')!, h.body);
            h.model.position.set(-1.25 + i * 0.5, 0, 0);
            scene.add(h.model);
            const mixer = new THREE.AnimationMixer(h.model);
            mixer.clipAction(lib.clips.get('Idle_Loop')!).play();
            mixers.push(mixer);
            i++;
          }
        cam.position.set(0, 1.7, 2.6);
        cam.lookAt(0, 1.55, 0);
        cam.fov = 30;
        cam.updateProjectionMatrix();
      }
      if (view === 'rack') {
        // Gun rack: every firearm side-on, plain (left) and fully modded (right).
        cast.length = 0;
        const ids = ALL_ITEMS.filter((d) => d.weapon).map((d) => d.id);
        ids.forEach((id, i) => {
          const col = i % 4;
          const row = Math.floor(i / 4);
          for (const modded of [false, true]) {
            const it = createItem(id);
            if (modded) modAll(it);
            const g = buildGun(lib, it);
            if (!g) continue;
            g.rotation.y = Math.PI / 2;
            g.position.set(-10.5 + col * 7 + (modded ? 3.2 : 0), 7.2 - row * 1.25, 0);
            g.scale.setScalar(2.2);
            scene.add(g);
          }
        });
        cam.position.set(0, 3.3, 14);
        cam.lookAt(0, 3.3, 0);
        scene.add(new THREE.AmbientLight(0xffffff, 1.4));
        ground.visible = false;
      }
      if (view === 'raw') {
        // A raw download (dev only: copy it under public/_wtmp), side-on and from above, to see what's where.
        cast.length = 0;
        const src = new URLSearchParams(location.hash.split('?')[1] ?? '').get('src') ?? '';
        const g = await new GLTFLoader().loadAsync(src);
        const box = new THREE.Box3().setFromObject(g.scene);
        const size = box.getSize(new THREE.Vector3());
        const k = 1.6 / Math.max(size.x, size.y, size.z);
        g.scene.scale.setScalar(k);
        // The model's +Z to the right; above it the same from the top (+Y towards the camera).
        const side = new THREE.Group().add(g.scene);
        side.rotation.y = Math.PI / 2;
        side.position.set(0, 1.75, 0);
        const top = new THREE.Group().add(g.scene.clone());
        top.rotation.set(Math.PI / 2, Math.PI / 2, 0, 'YXZ');
        top.position.set(0, 0.85, 0);
        scene.add(side, top);
        cam.position.set(0, 1.3, 3.2);
        cam.lookAt(0, 1.3, 0);
        scene.add(new THREE.AmbientLight(0xffffff, 1.6));
        ground.visible = false;
      }
      if (view === 'parts') {
        // Guns built from parts (models/ak.glb…), side-on: the factory gun and two builds, sockets as red dots.
        cast.length = 0;
        const parts = await loadWeaponParts();
        const builds: [string, [string[], string][]][] = [
          ['ak74m', []],
          ['ak74m', [[['pgrip'], 'ak_pg_rk9'], [['gastube'], 'ak_gt_b19'], [['gastube', 'sight'], 'holo'], [['handguard'], 'ak_hg_b10'], [['handguard', 'foregrip'], 'fgrip'], [['stock'], 'ak_st_pt1'], [['muzzle'], 'sup_545']]],
          ['ak74m', [[['pgrip'], 'ak_pg_moe'], [['handguard'], 'ak_hg_fab'], [['handguard', 'tactical'], 'tac_light'], [['stock'], 'ak_st_zhukov'], [['side'], 'pso1'], [['muzzle'], 'sup_dtk1p']]],
          ['aks74u', []],
          ['akm', []],
          ['akm', [[['handguard'], 'ak_hg_b10'], [['handguard', 'foregrip'], 'fgrip'], [['stock'], 'ak_st_zhukov'], [['muzzle'], 'sup_762'], [['side'], 'pso1']]],
          ['m4a1', [[['sight'], 'red_dot']]],
          ['m4a1', [[['handguard'], 'ar_hg_ris'], [['handguard', 'foregrip'], 'fgrip'], [['stock'], 'ar_st_ctr'], [['pgrip'], 'ar_pg_ergo'], [['mag'], 'mag_pmag30'], [['sight'], 'scope_4x'], [['barrel', 'muzzle'], 'sup_556']]],
          ['m4a1', [[['barrel'], 'ar_barrel_20'], [['handguard'], 'ar_hg_m16a4'], [['handguard', 'tactical'], 'tac_light'], [['stock'], 'ar_st_a2'], [['mag'], 'mag_stanag60'], [['sight'], 'holo'], [['barrel', 'muzzle'], 'brake']]],
        ];
        builds.forEach(([id, swaps], i) => {
          const it = createItem(id);
          for (const [p, part] of swaps) if (!installPart(it, p, createItem(part))) console.warn('does not fit', id, p.join('/'), part);
          const g = assembleGun(parts, it);
          if (!g) return;
          const dots: THREE.Object3D[] = [];
          g.traverse((o) => o.name.startsWith('socket_') && dots.push(o));
          for (const o of dots) o.add(new THREE.Mesh(new THREE.SphereGeometry(0.008), new THREE.MeshBasicMaterial({ color: 0xff2020 })));
          g.rotation.y = Math.PI / 2;
          g.position.set(i < 3 ? -1.1 : i < 6 ? 0 : 1.1, 1.75 - (i % 3) * 0.42, 0);
          scene.add(g);
        });
        cam.position.set(0, 1.33, 3.6);
        cam.lookAt(0, 1.33, 0);
        scene.add(new THREE.AmbientLight(0xffffff, 1.6));
        ground.visible = false;
      }
      cast.forEach((c, i) => {
        const eq = createEquipment();
        for (const e of c.eq) {
          const [def, slot] = e.split(':') as [string, keyof typeof eq.slots];
          eq.slots[slot] = createItem(def);
          const it = eq.slots[slot]!;
          if (c.modded && getDef(def).weapon) modAll(it);
        }
        if (c.visor && eq.slots.helmet) eq.slots.helmet.visorDown = true;
        const v = new CharacterView(lib, c.look, u, true);
        // (`&rest=1`: the creator's relaxed stance, Idle_Rest_<sex>.)
        const hq = new URLSearchParams(location.hash.split('?')[1] ?? '');
        v.restIdle = hq.get('rest') === '1';
        if (hq.get('pose')) CharacterView.restPose = hq.get('pose')!;
        const a = {
          pos: {
            x:
              (i - (cast.length - 1) / 2) *
              (view === 'guns' || view === 'gear' || view.startsWith('melee') || view === 'hats' || view === 'headwear' || view === 'helmets'
                ? view === 'hats' || view === 'headwear' || view === 'helmets'
                  ? view === 'hats' ? 0.55 : 0.6
                  : view.startsWith('melee')
                    ? 0.85
                    : 1.05
                : view === 'armor' || view === 'shapes'
                  ? 0.8
                  : 1.35),
            y: 0,
          },
          vel: view.startsWith('strafe')
            ? { x: [0, 2.6, -2.6, 0, 1.9][i]!, y: [2.6, 0, 0, -2.0, 1.9][i]! }
            : { x: 0, y: c.speed },
          facing:
            view === 'guns'
              ? 0
              : view.startsWith('melee')
                ? Math.PI / 2 - 0.9
                : view === 'gear'
                  ? Math.PI / 2 + [-0.7, 0.7, 2.6, -0.4, 3.4][i % 5]!
                  : Math.PI / 2 + Number(new URLSearchParams(location.hash.split('?')[1] ?? '').get('face') ?? 0),
          crouching: !!c.crouch,
          sprinting: false,
          eq,
          active: c.active,
          faction: 'npc',
          useT: c.use ? 1e9 : 0,
          useDef: c.use ?? null,
          usePart: c.part ?? null,
          reloadT: 0,
        } as unknown as Actor;
        if (view === 'gestures') (a as unknown as { cycle: 'reload' | 'use' | null }).cycle = c.reload ? 'reload' : c.use ? 'use' : null;
        scene.add(v.root);
        views.push({ v, a });
      });
      for (const id of view === 'guns' ||
      view === 'rack' ||
      view === 'gear' ||
      view.startsWith('strafe') ||
      view.startsWith('melee') ||
      view === 'hats' ||
      view === 'treat' ||
      view === 'parts' ||
      view === 'raw' ||
      view === 'kit' ||
      view === 'clothes' ||
      view === 'wear' ||
      view === 'gearlab' ||
      view === 'armor' ||
      view === 'helmets' ||
      view === 'shapes' ||
      view === 'mpfbbase'
        ? []
        : ['lena', 'mykola', 'vera']) {
        const img = document.createElement('img');
        img.src = renderPortrait(lib, lookFor(0, 'npc', id), 512);
        img.style.cssText =
          'position:fixed;top:12px;width:300px;height:300px;border:1px solid #555;left:' +
          (12 + ['lena', 'mykola', 'vera'].indexOf(id) * 310) +
          'px';
        document.body.appendChild(img);
      }
      (window as unknown as { __labReady?: boolean }).__labReady = true;
      (window as unknown as { __lab: unknown }).__lab = views;
      // `await __bench(60)`: ms per frame (update + render, synced with a 1-pixel read) and the triangles drawn.
      (window as unknown as { __bench: unknown }).__bench = (n = 60) => {
        const gl = renderer.getContext();
        const px = new Uint8Array(4);
        const frame = () => {
          for (const { v, a } of views) v.update(a, 1 / 60, true, true);
          renderer.render(scene, cam);
          gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
        };
        for (let i = 0; i < 10; i++) frame();
        const t0 = performance.now();
        for (let i = 0; i < n; i++) frame();
        const ms = (performance.now() - t0) / n;
        // Textures in use and their GPU memory (RGBA8 with mips: what WebP or JPEG unpack to).
        const seen = new Set<THREE.Texture>();
        scene.traverse((o) => {
          const ms = (o as THREE.Mesh).material;
          for (const m of ms ? (Array.isArray(ms) ? ms : [ms]) : [])
            for (const v of Object.values(m)) if ((v as THREE.Texture)?.isTexture) seen.add(v as THREE.Texture);
        });
        let texMB = 0;
        for (const t of seen) {
          const im = t.image as { width?: number; height?: number } | undefined;
          if (im?.width && im.height) texMB += (im.width * im.height * 4 * 1.33) / 2 ** 20;
        }
        return { ms: +ms.toFixed(2), tris: renderer.info.render.triangles, calls: renderer.info.render.calls, chars: views.length, textures: seen.size, texMB: Math.round(texMB), geometries: renderer.info.memory.geometries, programs: renderer.info.programs?.length ?? 0 };
      };
      // `__visor(true)` lowers every helmet's faceplate, `__visor(false)` raises them (they swing on the next frames).
      (window as unknown as { __visor: unknown }).__visor = (down: boolean) =>
        views.forEach(({ a }) => {
          const h = a.eq.slots.helmet;
          if (h) h.visorDown = down || undefined;
        });
      // Close-ups for checking gear: `__look(i, 'front'|'back'|'side'|'profile'|'q34'|'top', dist, y | boneName, dy)` (q34: a level three-quarter view) shows only
      // the i-th figure, aimed at a height or at a bone.
      // (`__labViews[i].v`: the CharacterView, for measuring in the console / page.evaluate)
      (window as unknown as { __labViews: unknown }).__labViews = views;
      (window as unknown as { __look: unknown }).__look = (i: number, mode: string, dist = 1.5, y: number | string = 1.3, dy = 0) => {
        views.forEach((l, j) => l.v.root.children.forEach((ch) => (ch.visible = j === i)));
        const v = views[i]!.v;
        const at = new THREE.Vector3(v.root.position.x, typeof y === 'number' ? y : 0, v.root.position.z);
        if (typeof y === 'string') {
          const re = new RegExp(`^${y}$`, 'i');
          let bone: THREE.Object3D | undefined;
          v.root.traverse((o) => {
            if (!bone && (o as THREE.Bone).isBone && re.test(o.name)) bone = o;
          });
          bone?.getWorldPosition(at);
        }
        at.y += dy;
        // (`r…`: the same views turned with the figure, which a stance or clip may have yawed: a true profile / 3/4)
        const rel = mode.startsWith('r');
        const d = ({ front: [0, 0.1, 1], back: [0, 0.1, -1], side: [1, 0.15, 0.6], profile: [1, 0.02, 0], q34: [0.75, 0.08, 0.75], top: [0, 1.73, 1], q: [0.7, 0.6, 0.7], sideR: [-1, 0.15, 0.6], q34R: [-0.75, 0.08, 0.75], backR: [-0.7, 0.3, -0.7] } as Record<string, number[]>)[rel ? mode.slice(1) : mode] ?? [0, 0, 1];
        const n = new THREE.Vector3(d[0], d[1], d[2]).normalize().multiplyScalar(dist);
        if (rel) {
          let hips: THREE.Object3D | undefined;
          v.root.traverse((o) => {
            if (!hips && (o as THREE.Bone).isBone && o.name === 'pelvis') hips = o;
          });
          const f = new THREE.Vector3(0, 0, 1).applyQuaternion((hips ?? v.root).getWorldQuaternion(new THREE.Quaternion()));
          const yaw = Math.atan2(f.x, f.z);
          n.applyAxisAngle(new THREE.Vector3(0, 1, 0), Number.isFinite(yaw) ? yaw : 0);
        }
        cam.position.copy(at).add(n);
        cam.lookAt(at);
        cam.updateMatrixWorld();
      };
      // Posture marks of figure i as it stands now (its own frame, mm; +z forward): head / neck joints vs the shoulders'
      // and hips' midpoints, the neck's lean (deg, + forward). `__marks(i)`.
      (window as unknown as { __marks: unknown }).__marks = (i: number) => {
        const root = views[i]!.v.root;
        root.updateMatrixWorld(true);
        const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
        const at = (re: RegExp) => {
          let b: THREE.Object3D | undefined;
          root.traverse((o) => {
            if (!b && (o as THREE.Bone).isBone && re.test(o.name)) b = o;
          });
          return b ? b.getWorldPosition(new THREE.Vector3()).applyMatrix4(inv) : new THREE.Vector3();
        };
        const head = at(/^head$/i), neck = at(/^neck_01$/), sh = at(/^upperarm_l$/).add(at(/^upperarm_r$/)).multiplyScalar(0.5), hip = at(/^thigh_l$/).add(at(/^thigh_r$/)).multiplyScalar(0.5);
        const mm = (v: number) => Math.round(v * 1000);
        return { headVsShoulder: mm(head.z - sh.z), neckVsShoulder: mm(neck.z - sh.z), shoulderVsHip: mm(sh.z - hip.z), neckLean: Math.round((Math.atan2(head.z - neck.z, head.y - neck.y) * 180) / Math.PI), neckLen: mm(head.distanceTo(neck)) };
      };
      // A contact sheet of head close-ups: every figure (a column each) from each view (a row each), drawn over the
      // page. `__sheet(['front','side','top'], 0.62, 160)`; `__sheet(['front','back'], 2.4, 160, 0, 0.9)` whole figures
      // (aimed at 0.9 m); `__sheet(null)` removes it.
      (window as unknown as { __sheet: unknown }).__sheet = (modes: string[] | null = ['front', 'side', 'top'], dist = 0.62, px = 150, dy = 0.14, aim: string | number = 'head') => {
        document.getElementById('lab-sheet')?.remove();
        if (!modes) {
          views.forEach((l) => l.v.root.children.forEach((ch) => (ch.visible = true)));
          return;
        }
        const look = (window as unknown as { __look: (i: number, m: string, d: number, y: string | number, dy: number) => void }).__look;
        const out = document.createElement('canvas');
        out.id = 'lab-sheet';
        out.width = views.length * px;
        out.height = modes.length * px;
        out.style.cssText = `position:fixed;left:0;top:0;width:${out.width}px;height:${out.height}px;z-index:9;background:#111`;
        const x = out.getContext('2d')!;
        const size = renderer.getSize(new THREE.Vector2());
        const aspect = cam.aspect;
        renderer.setSize(px, px, false);
        cam.aspect = 1;
        cam.updateProjectionMatrix();
        views.forEach((_, i) =>
          modes.forEach((m, j) => {
            look(i, m, dist, aim, m === 'top' ? 0.08 : dy);
            renderer.render(scene, cam);
            x.drawImage(renderer.domElement, 0, 0, renderer.domElement.width, renderer.domElement.height, i * px, j * px, px, px);
          }),
        );
        renderer.setSize(size.x, size.y, false);
        cam.aspect = aspect;
        cam.updateProjectionMatrix();
        document.body.appendChild(out);
      };
    });
    let last = performance.now();
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      for (const { v, a } of views) {
        const cyc = (a as unknown as { cycle?: 'reload' | 'use' | null }).cycle;
        // window.__gest.u pins every gesture at one phase (0..1) for frame-by-frame checks.
        const pin = (window as unknown as { __gest?: { u: number | null } }).__gest?.u;
        if (pin != null && pin !== (a as unknown as { pinned?: number }).pinned) {
          // The view takes the timer's length from its first value: start a fresh gesture at full length.
          (a as unknown as { pinned?: number }).pinned = pin;
          if (cyc === 'reload') a.reloadT = 2.6;
          if (cyc === 'use') a.useT = 4.5;
          v.update(a, 0, true, true);
        }
        if (cyc === 'reload') a.reloadT = pin != null ? Math.max(1e-4, 2.6 * (1 - pin)) : Math.max(0, 2.6 - ((now / 1000) % 3.2));
        if (cyc === 'use') a.useT = pin != null ? Math.max(1e-4, 4.5 * (1 - pin)) : Math.max(0.0001, 4.5 - ((now / 1000) % 5));
        v.update(a, dt, true, true);
        const solo = (window as unknown as { __gest?: { solo: number | null } }).__gest?.solo;
        if (solo != null) v.root.visible = views[solo]!.v === v;
        a.pos.y = 0;
        if (view.startsWith('strafe')) a.pos.x = views.indexOf(views.find((w) => w.a === a)!) * 1.3 - 2.6;
      }
      for (const m of mixers) m.update(dt);
      renderer.render(scene, cam);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      renderer.dispose();
    };
  }, []);
  return <canvas ref={ref} style={{ width: '100vw', height: '100vh', display: 'block' }} />;
}
