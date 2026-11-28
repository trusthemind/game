import * as THREE from 'three';

/**
 * Geometry helpers for fitting gear to bodies by measurement: posed surfaces with normals in a spatial
 * hash, and signed distances to them. Used at runtime (headwear, armour clearance) and by the dev fit
 * report (src/dev/fitMetrics.ts).
 */

export const CELL = 0.02;
export const FAR = 0.06;

export interface Surface {
  grid: Map<number, number[]>;
  p: Float32Array;
  n: Float32Array;
}

const v = new THREE.Vector3();

/** Integer cell coordinates packed into one number (±2^16 cells of 2 cm: ±1.3 km, plenty). */
const cellKey = (x: number, y: number, z: number) => ((x + 32768) * 65536 + (y + 32768)) * 65536 + (z + 32768);

/** World-space position of vertex i (skinned meshes posed by their skeleton). */
export function worldVertex(mesh: THREE.Mesh, i: number, out: THREE.Vector3): THREE.Vector3 {
  mesh.getVertexPosition(i, out);
  return out.applyMatrix4(mesh.matrixWorld);
}

/** Posed positions and area-weighted vertex normals of the surfaces gear is fitted against. */
export function buildSurface(meshes: THREE.Mesh[], keep?: (mesh: THREE.Mesh, i: number) => boolean, frame?: TorsoFrame): Surface {
  const pts: number[] = [];
  const nrm: number[] = [];
  const kept: boolean[] = [];
  for (const m of meshes) {
    const count = m.geometry.attributes.position!.count;
    const base = pts.length / 3;
    for (let i = 0; i < count; i++) {
      worldVertex(m, i, v);
      pts.push(v.x, v.y, v.z);
      nrm.push(0, 0, 0);
      kept.push(!keep || keep(m, i));
    }
    // Normals from the posed triangles (the bind normals don't survive skinning or quantization).
    const idx = m.geometry.index;
    const tri = idx ? idx.count : count;
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const cc = new THREE.Vector3();
    for (let t = 0; t < tri; t += 3) {
      const i0 = base + (idx ? idx.getX(t) : t);
      const i1 = base + (idx ? idx.getX(t + 1) : t + 1);
      const i2 = base + (idx ? idx.getX(t + 2) : t + 2);
      a.fromArray(pts, i0 * 3);
      b.fromArray(pts, i1 * 3).sub(a);
      cc.fromArray(pts, i2 * 3).sub(a);
      const fn = b.cross(cc);
      for (const i of [i0, i1, i2]) {
        nrm[i * 3] += fn.x;
        nrm[i * 3 + 1] += fn.y;
        nrm[i * 3 + 2] += fn.z;
      }
    }
  }
  const o = new THREE.Vector3();
  for (let i = 0; i < nrm.length; i += 3) {
    const l = Math.hypot(nrm[i]!, nrm[i + 1]!, nrm[i + 2]!) || 1;
    nrm[i] /= l;
    nrm[i + 1] /= l;
    nrm[i + 2] /= l;
    // On a torso, straps and collars are double-sided: turn back faces to face away from the spine,
    // so "behind the strap" reads as inside rather than outside.
    if (frame) {
      outward(frame, v.fromArray(pts, i), o);
      if (nrm[i]! * o.x + nrm[i + 1]! * o.y + nrm[i + 2]! * o.z < -0.3) {
        nrm[i] = -nrm[i]!;
        nrm[i + 1] = -nrm[i + 1]!;
        nrm[i + 2] = -nrm[i + 2]!;
      }
    }
  }
  const grid = new Map<number, number[]>();
  for (let i = 0; i < pts.length / 3; i++) {
    if (!kept[i]) continue;
    const k = cellKey(Math.floor(pts[i * 3]! / CELL), Math.floor(pts[i * 3 + 1]! / CELL), Math.floor(pts[i * 3 + 2]! / CELL));
    let c = grid.get(k);
    if (!c) grid.set(k, (c = []));
    c.push(i);
  }
  return { grid, p: new Float32Array(pts), n: new Float32Array(nrm) };
}

/** Nearest surface point to q within `far`: its index and q's signed distance along its normal. */
export function nearest(s: Surface, q: THREE.Vector3, far = FAR): { i: number; d: number } | null {
  const r = Math.ceil(far / CELL);
  const cx = Math.floor(q.x / CELL);
  const cy = Math.floor(q.y / CELL);
  const cz = Math.floor(q.z / CELL);
  let best = -1;
  let bd = far * far;
  for (let dx = -r; dx <= r; dx++)
    for (let dy = -r; dy <= r; dy++)
      for (let dz = -r; dz <= r; dz++) {
        const c = s.grid.get(cellKey(cx + dx, cy + dy, cz + dz));
        if (!c) continue;
        for (const i of c) {
          const ex = s.p[i * 3]! - q.x;
          const ey = s.p[i * 3 + 1]! - q.y;
          const ez = s.p[i * 3 + 2]! - q.z;
          const d = ex * ex + ey * ey + ez * ez;
          if (d < bd) {
            bd = d;
            best = i;
          }
        }
      }
  if (best < 0) return null;
  const d = (q.x - s.p[best * 3]!) * s.n[best * 3]! + (q.y - s.p[best * 3 + 1]!) * s.n[best * 3 + 1]! + (q.z - s.p[best * 3 + 2]!) * s.n[best * 3 + 2]!;
  return { i: best, d };
}

/** Signed distance of q to the nearest surface point along that point's normal; null when nothing is within `far`. */
export function signedDistance(s: Surface, q: THREE.Vector3, far = FAR): number | null {
  return nearest(s, q, far)?.d ?? null;
}

// ── Fitting ──────────────────────────────────────────────────────────────────

/** Index of the bone with the largest skin weight on vertex i. */
export function dominantBone(mesh: THREE.SkinnedMesh, i: number): number {
  const si = mesh.geometry.attributes.skinIndex!;
  const sw = mesh.geometry.attributes.skinWeight!;
  let best = 0;
  let bw = -1;
  for (let k = 0; k < 4; k++) {
    const wt = sw.getComponent(i, k);
    if (wt > bw) {
      bw = wt;
      best = si.getComponent(i, k);
    }
  }
  return best;
}

const _r = new THREE.Quaternion();
const _ri = new THREE.Quaternion();
const _t = new THREE.Vector3();

/**
 * Find the scale (sideways/forward together, and up) and shift (up, forward) in the character's frame
 * that puts `sample` points `clearance` metres outside surface `s`, pivoting on `anchor`. Coordinate
 * descent on a cost that punishes penetration 25× harder than a gap. Returns the world-space correction.
 */
export function fitToSurface(
  sample: THREE.Vector3[],
  s: Surface,
  anchor: THREE.Vector3,
  frame: THREE.Quaternion,
  clearance: number,
  keepOut: THREE.Vector3[] = [],
): THREE.Matrix4 {
  _r.copy(frame);
  _ri.copy(frame).invert();
  // Sample points in the frame, relative to the anchor.
  const local = sample.map((p) => p.clone().sub(anchor).applyQuaternion(_ri));
  // Points of the rest of the piece (brim, peak, flaps): they needn't touch, but mustn't go through.
  const outside = keepOut.map((p) => p.clone().sub(anchor).applyQuaternion(_ri));
  const q = new THREE.Vector3();
  const cost = (k: number[]) => {
    let c = 0;
    for (const l of outside) {
      q.set(l.x * k[0]!, l.y * k[1]! + k[2]!, l.z * k[0]! + k[3]!).applyQuaternion(_r).add(anchor);
      const n = nearest(s, q, 0.03);
      if (n && n.d < 0.002) c += (25 * (n.d - 0.002) ** 2 * local.length) / Math.max(1, outside.length);
    }
    for (const l of local) {
      q.set(l.x * k[0]!, l.y * k[1]! + k[2]!, l.z * k[0]! + k[3]!).applyQuaternion(_r).add(anchor);
      const n = nearest(s, q, 0.06);
      if (!n) {
        c += 0.06 * 0.06 * 0.5;
        continue;
      }
      const e = n.d - clearance;
      c += e < 0 ? 25 * e * e : e * e;
    }
    return c / Math.max(1, local.length);
  };
  const k = [1, 1, 0, 0];
  const step = [0.06, 0.06, 0.012, 0.008];
  let best = cost(k);
  for (let round = 0; round < 6; round++) {
    let improved = false;
    for (let j = 0; j < 4; j++)
      for (const sign of [1, -1]) {
        const t = k.slice();
        t[j]! += sign * step[j]!;
        if (j < 2 && (t[j]! < 0.7 || t[j]! > 1.35)) continue;
        const c = cost(t);
        if (c < best) {
          best = c;
          k.splice(0, 4, ...t);
          improved = true;
        }
      }
    if (!improved) for (let j = 0; j < 4; j++) step[j]! /= 2;
  }
  // T = translate(anchor + R·shift) · R · S · R⁻¹ · translate(−anchor)
  const m = new THREE.Matrix4().makeTranslation(-anchor.x, -anchor.y, -anchor.z);
  m.premultiply(new THREE.Matrix4().makeRotationFromQuaternion(_ri));
  m.premultiply(new THREE.Matrix4().makeScale(k[0]!, k[1]!, k[0]!));
  m.premultiply(new THREE.Matrix4().makeRotationFromQuaternion(_r));
  _t.set(0, k[2]!, k[3]!).applyQuaternion(_r).add(anchor);
  m.premultiply(new THREE.Matrix4().makeTranslation(_t.x, _t.y, _t.z));
  return m;
}

/**
 * Centre of the ring the curled fingers make around `axis` (least-squares circle through the finger
 * joints, projected on the plane across the axis). Null when the hand is too open to say.
 */
export function fistCenter(joints: THREE.Vector3[], axis: THREE.Vector3): { center: THREE.Vector3; radius: number } | null {
  if (joints.length < 4) return null;
  const m = new THREE.Vector3();
  for (const p of joints) m.add(p);
  m.divideScalar(joints.length);
  const u = new THREE.Vector3(1, 0, 0);
  if (Math.abs(u.dot(axis)) > 0.9) u.set(0, 1, 0);
  u.addScaledVector(axis, -u.dot(axis)).normalize();
  const vv = new THREE.Vector3().crossVectors(axis, u);
  // Kåsa fit: x² + y² = a·x + b·y + c
  let sxx = 0, sxy = 0, syy = 0, sx = 0, sy = 0, sxz = 0, syz = 0, sz = 0;
  const n = joints.length;
  for (const p of joints) {
    const d = p.clone().sub(m);
    const x = d.dot(u);
    const y = d.dot(vv);
    const z = x * x + y * y;
    sxx += x * x;
    sxy += x * y;
    syy += y * y;
    sx += x;
    sy += y;
    sxz += x * z;
    syz += y * z;
    sz += z;
  }
  const A = new THREE.Matrix3().set(sxx, sxy, sx, sxy, syy, sy, sx, sy, n);
  if (Math.abs(A.determinant()) < 1e-12) return null;
  const sol = new THREE.Vector3(sxz, syz, sz).applyMatrix3(A.invert());
  const cx = sol.x / 2;
  const cy = sol.y / 2;
  const radius = Math.sqrt(Math.max(0, sol.z + cx * cx + cy * cy));
  if (!Number.isFinite(radius) || radius > 0.07 || radius < 0.008) return null;
  return { center: m.addScaledVector(u, cx).addScaledVector(vv, cy), radius };
}

const _sum = new THREE.Matrix4();
const _bm = new THREE.Matrix4();

/** The linear map from vertex i's mesh-space position to world space under the current pose. */
function skinTransform(mesh: THREE.SkinnedMesh, i: number, out: THREE.Matrix4): THREE.Matrix4 {
  const si = mesh.geometry.attributes.skinIndex!;
  const sw = mesh.geometry.attributes.skinWeight!;
  const e = _sum.elements.fill(0);
  for (let k = 0; k < 4; k++) {
    const wt = sw.getComponent(i, k);
    if (!wt) continue;
    const b = si.getComponent(i, k);
    _bm.multiplyMatrices(mesh.skeleton.bones[b]!.matrixWorld, mesh.skeleton.boneInverses[b]!);
    for (let j = 0; j < 16; j++) e[j]! += wt * _bm.elements[j]!;
  }
  return out.multiplyMatrices(mesh.matrixWorld, mesh.bindMatrixInverse).multiply(_sum).multiply(mesh.bindMatrix);
}


// ── Torso frame ──────────────────────────────────────────────────────────────

/** A torso's own frame: origin at the pelvis, `dir` up the spine, `u`/`w` across it. */
export interface TorsoFrame {
  o: THREE.Vector3;
  dir: THREE.Vector3;
  u: THREE.Vector3;
  w: THREE.Vector3;
}

/** The spine-aligned frame of a torso: from `pelvis` towards `neck`, `right` giving the side direction. */
export function torsoFrame(pelvis: THREE.Vector3, neck: THREE.Vector3, right: THREE.Vector3): TorsoFrame {
  const dir = neck.clone().sub(pelvis).normalize();
  const u = right.clone().addScaledVector(dir, -right.dot(dir)).normalize();
  return { o: pelvis.clone(), dir, u, w: new THREE.Vector3().crossVectors(dir, u) };
}

const _d = new THREE.Vector3();

/** Unit direction from the spine to q, across the spine (zero-length on the axis). */
function outward(f: TorsoFrame, q: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
  _d.subVectors(q, f.o);
  return out.copy(f.u).multiplyScalar(_d.dot(f.u)).addScaledVector(f.w, _d.dot(f.w)).normalize();
}

/**
 * How far each vertex of a skinned shell must move (in its own mesh space) to sit at least `clearance`
 * metres outside surface `s`, measured in the current pose. The push is spread to neighbours so the
 * shell bulges smoothly over a buckle instead of denting round it. Null when nothing pokes through.
 */
export function clearanceOffsets(mesh: THREE.SkinnedMesh, s: Surface, clearance: number): Float32Array | null {
  const geo = mesh.geometry;
  const count = geo.attributes.position!.count;
  const out = new Float32Array(count * 3);
  const m = new THREE.Matrix4();
  const lin = new THREE.Matrix3();
  const p = new THREE.Vector3();
  const dw = new THREE.Vector3();
  let any = false;
  for (let i = 0; i < count; i++) {
    worldVertex(mesh, i, p);
    const n = nearest(s, p, 0.06);
    if (!n || n.d >= clearance) continue;
    dw.set(s.n[n.i * 3]!, s.n[n.i * 3 + 1]!, s.n[n.i * 3 + 2]!).multiplyScalar(clearance - n.d);
    lin.setFromMatrix4(skinTransform(mesh, i, m)).invert();
    dw.applyMatrix3(lin).toArray(out, i * 3);
    any = true;
  }
  if (!any) return null;
  spread(geo, out);
  return out;
}

/** Spread pushes to neighbouring vertices: each takes the larger of its own push and 70% of the neighbours' average. */
function spread(geo: THREE.BufferGeometry, out: Float32Array): void {
  const count = geo.attributes.position!.count;
  const idx = geo.index;
  if (idx) {
    const nb: number[][] = Array.from({ length: count }, () => []);
    for (let t = 0; t < idx.count; t += 3)
      for (let e = 0; e < 3; e++) {
        const a = idx.getX(t + e);
        const b = idx.getX(t + ((e + 1) % 3));
        nb[a]!.push(b);
        nb[b]!.push(a);
      }
    for (let it = 0; it < 3; it++) {
      const prev = out.slice();
      for (let i = 0; i < count; i++) {
        const ns = nb[i]!;
        if (!ns.length) continue;
        let x = 0, y = 0, z = 0;
        for (const j of ns) {
          x += prev[j * 3]!;
          y += prev[j * 3 + 1]!;
          z += prev[j * 3 + 2]!;
        }
        x /= ns.length;
        y /= ns.length;
        z /= ns.length;
        const own = Math.hypot(prev[i * 3]!, prev[i * 3 + 1]!, prev[i * 3 + 2]!);
        if (Math.hypot(x, y, z) * 0.7 > own) {
          out[i * 3] = x * 0.7;
          out[i * 3 + 1] = y * 0.7;
          out[i * 3 + 2] = z * 0.7;
        }
      }
    }
  }
}
