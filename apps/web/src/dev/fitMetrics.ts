import * as THREE from 'three';
import type { CharacterView } from '../render/character';
import { buildSurface, dominantBone, signedDistance, worldVertex, type Surface } from '../render/fitting';

/**
 * Numeric fit check for worn and held gear, so fitting work is judged by numbers instead of screenshots.
 *
 * Worn pieces (armour shells, rigs, hats, helmets, backpacks, sewn-on details) are tagged with
 * `userData.fit = "<kind>:<id>"` in CharacterView.syncGear. For each one, every vertex is posed (skinning
 * included) and compared with the nearest point of the surface under it (body + clothing), along that
 * surface's normal:
 *   in%   share of vertices more than 3 mm *inside* the surface (the body pokes through the gear)
 *   maxIn deepest penetration, mm
 *   gap50 / gap95  median and 95th percentile distance off the surface, mm (floating gear has big gaps)
 *   far%  share of vertices with no surface within 6 cm (hanging in the air)
 * Held weapons report how the hand meets them:
 *   palm  distance from the palm centre to the grip axis, mm (≈ handle radius + palm, 15–35 is right)
 *   tips  mean distance of the fingertips to the grip axis, mm (closed fist ≈ 10–35)
 *   handR / handL  distance from each hand to the nearest point of a gun, mm
 */
export interface FitRow {
  who: string;
  piece: string;
  verts: number;
  inPct?: number;
  maxIn?: number;
  gap50?: number;
  gap95?: number;
  farPct?: number;
  /** Closest approach to the surface below (2nd percentile), mm: how well a pack or pouch sits against it. */
  touch?: number;
  /** Centre of the penetrating vertices in the character's frame, cm (x side, y height, z front). */
  where?: string;
  palm?: number;
  tips?: number;
  handR?: number;
  handL?: number;
  verdict: 'ok' | 'warn' | 'bad';
}

const v = new THREE.Vector3();
const w = new THREE.Vector3();

const pct = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0;
const mm = (m: number) => Math.round(m * 1000);

interface ViewInternals {
  root: THREE.Object3D;
  bodyMeshes: THREE.SkinnedMesh[];
  outfitMeshes: THREE.SkinnedMesh[];
  held: THREE.Object3D | null;
  heldKind: 'gun' | 'melee' | null;
  handR: THREE.Bone | null;
  handL: THREE.Bone | null;
  fingers: (THREE.Bone | null)[];
  skinned: THREE.SkinnedMesh;
}

/** Measure every tagged piece on one character (call after the pose has been updated). */
export function measureFit(view: CharacterView, who: string): FitRow[] {
  const c = view as unknown as ViewInternals;
  c.root.updateMatrixWorld(true);
  const rows: FitRow[] = [];
  const under = [...c.bodyMeshes, ...c.outfitMeshes.filter((m) => m.visible)];

  // Group tagged meshes by piece.
  const pieces = new Map<string, THREE.Mesh[]>();
  c.root.traverse((o) => {
    let tag: string | undefined;
    for (let p: THREE.Object3D | null = o; p && !tag; p = p.parent) tag = p.userData.fit as string | undefined;
    const m = o as THREE.Mesh;
    if (!tag || !m.isMesh || !m.visible) return;
    let list = pieces.get(tag);
    if (!list) pieces.set(tag, (list = []));
    list.push(m);
  });

  // Each layer is measured against everything worn under it: armour against body and clothes, a rig
  // against those plus the armour, pouches and packs against all of it. On the torso, arms and head are
  // left out (they hang beside it) and back faces are turned outwards (double-sided straps).
  const layer = (piece: string) => (/^(armor|hat|helmet):/.test(piece) ? 1 : /^rig:/.test(piece) ? 2 : 3);
  const ARM = /^(upperarm|lowerarm|hand|index|middle|ring|pinky|thumb|head)/i;
  const frame = view.torsoFrame();
  const below = new Map<string, Surface>();
  const surfaceFor = (l: number, torso: boolean) => {
    const key = `${l}${torso}`;
    let s = below.get(key);
    if (!s) {
      const extra = [...pieces].filter(([p]) => layer(p) < l && !/^(hat|helmet|melee|gun):/.test(p)).flatMap(([, ms]) => ms);
      const keep = torso
        ? (m: THREE.Mesh, i: number) => {
            const sk = m as THREE.SkinnedMesh;
            return !sk.isSkinnedMesh || !ARM.test(sk.skeleton.bones[dominantBone(sk, i)]?.name ?? '');
          }
        : undefined;
      below.set(key, (s = buildSurface([...under, ...extra], keep, torso ? frame : undefined)));
    }
    return s;
  };

  for (const [piece, meshes] of pieces) {
    const surface = surfaceFor(layer(piece), !/^(hat|helmet):/.test(piece));
    if (piece.startsWith('melee:') || piece.startsWith('gun:')) continue;
    const d: number[] = [];
    let far = 0;
    let n = 0;
    const where = new THREE.Vector3();
    let nIn = 0;
    const toLocal = c.root.matrixWorld.clone().invert();
    for (const m of meshes) {
      const count = m.geometry.attributes.position!.count;
      // Detail meshes can be dense; a stride keeps it fast without changing the statistics much.
      const step = Math.max(1, Math.floor(count / 4000));
      for (let i = 0; i < count; i += step) {
        n++;
        const s = signedDistance(surface, worldVertex(m, i, v));
        if (s === null) far++;
        else d.push(s);
        if (s !== null && s < -0.003) {
          where.add(v.applyMatrix4(toLocal));
          nIn++;
        }
      }
    }
    d.sort((a, b) => a - b);
    const inside = d.filter((x) => x < -0.003);
    const gaps = d.filter((x) => x >= 0);
    const row: FitRow = {
      who,
      piece,
      verts: n,
      inPct: Math.round((inside.length / Math.max(1, n)) * 1000) / 10,
      maxIn: inside.length ? -mm(d[0]!) : 0,
      gap50: mm(pct(gaps, 0.5)),
      gap95: mm(pct(gaps, 0.95)),
      farPct: Math.round((far / Math.max(1, n)) * 1000) / 10,
      verdict: 'ok',
    };
    // Details and packs sit on top of other gear, so only penetration matters for them.
    // Pouches and packs stick out by design: judge them by penetration and by how close they come (touch).
    const onTop = /detail|backpack/.test(piece);
    if (nIn) row.where = where.divideScalar(nIn).toArray().map((x) => Math.round(x * 100)).join(',');
    row.touch = mm(pct(d.map(Math.abs).sort((a, b) => a - b), 0.02));
    if (row.inPct! > 8 || row.maxIn! > 25 || (!onTop && row.farPct! > 15) || (onTop && row.touch > 60)) row.verdict = 'bad';
    else if (row.inPct! > 2 || row.maxIn! > 10 || (!onTop && (row.gap95! > 40 || row.farPct! > 3)) || (onTop && row.touch > 25)) row.verdict = 'warn';
    rows.push(row);
  }

  // Held weapon.
  if (c.held && c.handR) {
    const tag = (c.held.userData.fit as string | undefined) ?? `${c.heldKind}:?`;
    if (c.heldKind === 'melee') {
      const [index, middle, pinky] = c.fingers;
      const origin = new THREE.Vector3().setFromMatrixPosition(c.held.matrixWorld);
      const axis = new THREE.Vector3(0, 0, 1).transformDirection(c.held.matrixWorld);
      const toAxis = (p: THREE.Vector3) => w.subVectors(p, origin).cross(axis).length();
      const palm = c.handR.getWorldPosition(new THREE.Vector3());
      if (middle) palm.lerp(middle.getWorldPosition(v), 0.6);
      const tipNames = ['index_03_r', 'middle_03_r', 'ring_03_r', 'pinky_03_r'];
      const tips = tipNames.map((nm) => c.skinned.skeleton.getBoneByName(nm)).filter((b): b is THREE.Bone => !!b);
      const tipD = tips.map((b) => toAxis(b.getWorldPosition(v)));
      const row: FitRow = { who, piece: tag, verts: 0, palm: mm(toAxis(palm)), tips: mm(tipD.reduce((a, b) => a + b, 0) / Math.max(1, tipD.length)), verdict: 'ok' };
      if (row.palm! > 60 || row.tips! > 70) row.verdict = 'bad';
      else if (row.palm! > 40 || row.tips! > 45) row.verdict = 'warn';
      void index;
      void pinky;
      rows.push(row);
    } else {
      const handDist = (bone: THREE.Bone | null) => {
        if (!bone) return undefined;
        const hp = bone.getWorldPosition(new THREE.Vector3());
        let best = Infinity;
        c.held!.traverse((o) => {
          const m = o as THREE.Mesh;
          if (!m.isMesh) return;
          const count = m.geometry.attributes.position!.count;
          for (let i = 0; i < count; i += Math.max(1, Math.floor(count / 3000))) best = Math.min(best, worldVertex(m, i, v).distanceTo(hp));
        });
        return mm(best);
      };
      const row: FitRow = { who, piece: tag, verts: 0, handR: handDist(c.handR), handL: handDist(c.handL), verdict: 'ok' };
      if ((row.handR ?? 0) > 90) row.verdict = 'bad';
      else if ((row.handR ?? 0) > 50 || (row.handL ?? 0) > 120) row.verdict = 'warn';
      rows.push(row);
    }
  }
  return rows;
}

/** Fixed-width table, a few hundred bytes per character: cheap to read in a terminal or a log. */
export function formatFit(rows: FitRow[]): string {
  const head = 'verdict who            piece                 verts  in%  maxIn gap50 gap95 far% touch  palm tips handR handL';
  const f = (x: number | undefined, wd: number) => (x === undefined ? '' : String(x)).padStart(wd);
  return [
    head,
    ...rows.map(
      (r) =>
        `${r.verdict.padEnd(7)} ${r.who.padEnd(14).slice(0, 14)} ${r.piece.padEnd(21).slice(0, 21)} ${f(r.verts, 5)} ${f(r.inPct, 4)} ${f(r.maxIn, 5)} ${f(r.gap50, 5)} ${f(r.gap95, 5)} ${f(r.farPct, 4)} ${f(r.touch, 5)} ${f(r.palm, 5)} ${f(r.tips, 4)} ${f(r.handR, 5)} ${f(r.handL, 5)}`,
    ),
  ].join('\n');
}
