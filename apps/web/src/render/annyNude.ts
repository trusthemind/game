import * as THREE from 'three';
import { modelUrl } from './assets';

/**
 * The Anny bodies' (the default ones) underwear and anatomy, as their own meshes (tools/assets/anny/nude_skin.mjs:
 * the MPFB2 pieces, CC0, carried onto Anny; models/anny_body_<sex>.json): their skin has no underwear in it. The
 * underwear is drawn with the 'nevernude' setting (the default) and the anatomy with 'nude (adults only)', each
 * where no garment covers it (CharacterView.coverUnderwear). Positions in the Anny body's bind space, skin weights
 * by bone name. Loaded once per sex.
 */
export interface AnnyPiece {
  name: string;
  pos: number[];
  /** Anatomy only: the body's uv (it is drawn in the body's skin). */
  uv?: number[];
  names: string[];
  bones: number[];
  weights: number[];
  index: number[];
  /** Underwear only: 'top' or 'pants', the garment that covers it. */
  covers?: 'top' | 'pants';
}
export interface AnnyBody {
  anatomy: AnnyPiece[];
  underwear: AnnyPiece[];
}

const cache = new Map<'m' | 'f', Promise<AnnyBody | null>>();

export function loadAnnyBody(sex: 'm' | 'f'): Promise<AnnyBody | null> {
  let p = cache.get(sex);
  if (!p) {
    p = fetch(modelUrl(`anny_body_${sex}.json`))
      .then((r) => (r.ok ? (r.json() as Promise<AnnyBody>) : null))
      .catch(() => null);
    cache.set(sex, p);
  }
  return p;
}

/** A piece as geometry for the body (skin indices into its skeleton). */
export function pieceGeometry(piece: AnnyPiece, skeleton: THREE.Skeleton): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(piece.pos, 3));
  if (piece.uv) g.setAttribute('uv', new THREE.Float32BufferAttribute(piece.uv, 2));
  const byName = piece.names.map((n) => Math.max(0, skeleton.bones.findIndex((b) => b.name === n)));
  g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(piece.bones.map((b) => byName[b]!), 4));
  g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(piece.weights, 4));
  g.setIndex(piece.index);
  g.computeVertexNormals();
  return g;
}

/** The underwear's fabric: a matte grey, as the reference's sports set. */
export const UNDERWEAR_COLOR = 0x8a8a8c;
