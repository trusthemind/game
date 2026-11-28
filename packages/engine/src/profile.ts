import { addItem, carryGrids, removeItem, type ItemInstance, createEquipment, createGrid, createItem, type Equipment, type GridContainer, SLOTS, CLOTHING_SLOTS } from './items/inventory';
import { dressOutfit, generateLoadout, OUTFITS, starterClothes, starterKit } from './items/loadouts';
import { getDef, ITEMS } from './items/defs';
import { upgradeLegacyGun } from './items/mods';
import { Rng } from './core/rng';
import { INITIAL_AFFINITY, NPCS } from './dialogue/npcs';
import { newRelationship, type Relationship } from './dialogue/types';
import type { Difficulty, Grave, RaidResult } from './sim/raid';
import { applyRaidToTasks, type TaskState } from './tasks';
import { newHideout, type HideoutState } from './hideout';
import { resolveFace, resolveShape, SHAPE_PRESETS, type FaceSpec, type ShapeSpec } from './shape';
import { beardId, DEFAULT_HAIR, HAIR_BY_ID } from './hair';
import { resolveIdentity, type IdentitySpec } from './identity';
import { companionLevel, companionRaidXp, companionState, gearTierFor, upgradeCompanionGear, type CompanionState } from './companions';

export const PROFILE_VERSION = 13;

export interface ProfileStats {
  raids: number;
  survived: number;
  kills: number;
  deaths: number;
  mia: number;
  bestHaul: number;
  timePlayed: number;
}

export interface Settings {
  quality: 'auto' | 'low' | 'medium' | 'high';
  showPerf: boolean;
  volume: number;
  difficulty: Difficulty;
  /** Bandage bleeds / splint fractures automatically when the shooting stops. */
  autoHeal: boolean;
  /**
   * How uncovered bodies are drawn (client rendering only; characters are adults): 'nevernude' (default) shows
   * underwear where no clothing covers the body, 'nude' the bare body there. Clothing always covers.
   */
  nudity: Nudity;
}

export type Nudity = 'nevernude' | 'nude';
export const NUDITY_VALUES: readonly Nudity[] = ['nevernude', 'nude'];
/** A stored nudity value, or the default ('nevernude') for anything else. */
export const tidyNudity = (v: unknown): Nudity => (v === 'nude' ? 'nude' : 'nevernude');

/** Player character look (rendering only; persisted so you see the same survivor everywhere). */
export interface PlayerLook {
  sex: 'm' | 'f';
  skin: number;
  /** A hairstyle id (hair.ts HAIR_STYLES). */
  hair: string;
  hairColor: number;
  /** A facial hair id (hair.ts BEARD_STYLES); 'none' is clean shaven. Saves before v12 had true/false. */
  beard: string;
  /** Beard colour when it isn't the hair's (unset: matches the hair). */
  beardColor?: number;
  /** Body shape (shape.ts): a preset's id or the sliders. Unset reads as the sex's 'average'. */
  shape?: ShapeSpec;
  /** Face (shape.ts): a preset's id or the sliders. Unset reads as 'classic' (the modelled face). */
  face?: FaceSpec;
  /** Face identity (identity.ts): an id or a blend of up to three (MPFB bodies; the sliders tune on top). Optional
   * since v13 (older saves: unset, the base face). */
  faceId?: IdentitySpec;
  /** A hero head (HERO_HEADS) worn in place of the body's own head and hair. Unset: our own head. */
  hero?: string;
}

/** Hand-finished heads a player can wear instead of the generated one (web: render/heroHead.ts). */
export const HERO_HEADS: Record<string, { sex: 'm' | 'f'; label: string; skin: number; body?: string }> = {
  // skin: the median of the face texture over cheeks and forehead (sRGB), so the body matches the face.
  // body: a whole rigged body of the same person (public/models/bodies/<body>.glb, tools/assets/hero) worn instead
  // of ours and its clothes; without it the hero head goes on our body.
  elin: { sex: 'f', label: 'Elin', skin: 0xa08976, body: 'hero_elin' },
};

export const DEFAULT_LOOK: PlayerLook = { sex: 'm', skin: 0xe3b08e, hair: 'short', hairColor: 0x3a281b, beard: 'full', shape: 'average' };

export interface Profile {
  version: number;
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  /** Monotonic revision used for server sync (optimistic concurrency). */
  rev: number;
  money: number;
  xp: number;
  stash: GridContainer;
  equipment: Equipment;
  stats: ProfileStats;
  npcs: Record<string, Relationship>;
  /** NPC currently set to join the next raid. */
  companion: string | null;
  companionEq: Record<string, Equipment>;
  /** Level progress and wounds per companion (see companions.ts). */
  companions: Record<string, CompanionState>;
  lastFreeKit: number;
  settings: Settings;
  look: PlayerLook;
  /** Your body + gear from the last death, waiting on that map for one recovery raid (Easy/Normal). */
  grave: Grave | null;
  /** Task progress by task id. */
  tasks: Record<string, TaskState>;
  /** Base stations, running crafts, bitcoin farm clock. */
  hideout: HideoutState;
}

/** Hair and beard ids that exist (an unknown style is the sex's default); colours are numbers. In place. */
export function tidyLook(look: PlayerLook): PlayerLook {
  if (typeof look.hair !== 'string' || !HAIR_BY_ID[look.hair]) look.hair = DEFAULT_HAIR[look.sex === 'f' ? 'f' : 'm'];
  if (typeof look.hairColor !== 'number') look.hairColor = DEFAULT_LOOK.hairColor;
  look.beard = look.sex === 'f' ? 'none' : beardId(look.beard);
  if (look.beardColor !== undefined && (typeof look.beardColor !== 'number' || look.sex === 'f')) delete look.beardColor;
  if (look.hero !== undefined && HERO_HEADS[look.hero]?.sex !== look.sex) delete look.hero;
  if (look.faceId !== undefined) {
    const mix = resolveIdentity(look.faceId, look.sex === 'f' ? 'f' : 'm');
    if (!mix.length) delete look.faceId;
    else look.faceId = mix.length === 1 && mix[0]!.w >= 0.999 ? mix[0]!.id : mix;
  }
  return look;
}

export function createProfile(name = 'Survivor', id = randomId(), look: PlayerLook = DEFAULT_LOOK): Profile {
  const stash = createGrid(10, 40, true);
  for (const [def, n] of [['a_9x18', 50], ['bandage', 1], ['crackers', 1], ['b_sling', 1], ['crowbar', 1]] as const) addItem(stash, createItem(def, { stack: n }));
  const npcs: Record<string, Relationship> = {};
  for (const id of Object.keys(NPCS)) npcs[id] = { ...newRelationship(), affinity: INITIAL_AFFINITY[id] ?? 0 };
  const now = Date.now();
  return {
    version: PROFILE_VERSION,
    id,
    name,
    createdAt: now,
    updatedAt: now,
    rev: 0,
    money: 60000,
    xp: 0,
    stash,
    equipment: starterKit(),
    stats: { raids: 0, survived: 0, kills: 0, deaths: 0, mia: 0, bestHaul: 0, timePlayed: 0 },
    npcs,
    companion: null,
    companionEq: {},
    companions: {},
    lastFreeKit: 0,
    settings: { quality: 'auto', showPerf: false, volume: 0.7, difficulty: 'normal', autoHeal: true, nudity: 'nevernude' },
    look: { ...look },
    grave: null,
    tasks: {},
    hideout: newHideout(now),
  };
}

/** Forward-migrate any older saved profile. Never throws: falls back to a fresh profile on garbage input. */
/**
 * Wherever a gun that is now built from parts lies (gear, stash, a companion's kit, your grave), it gets its factory
 * parts; its old attachments go back on, or into the stash if none fits.
 */
function rebuildGuns(out: Profile): void {
  const spare: ItemInstance[] = [];
  const visit = (o: unknown): void => {
    if (!o || typeof o !== 'object') return;
    if (Array.isArray(o)) return o.forEach(visit);
    const it = o as Partial<ItemInstance>;
    if (typeof it.def === 'string' && typeof it.uid === 'string' && ITEMS[it.def]?.weapon?.sockets) spare.push(...upgradeLegacyGun(it as ItemInstance));
    for (const v of Object.values(o)) visit(v);
  };
  visit(out);
  for (const m of spare) addItem(out.stash, m);
}

/** Items whose kind no longer exists (renamed or cut) disappear instead of breaking the save. */
function dropUnknownItems(out: Profile): void {
  const ok = (it: unknown) => !!it && typeof (it as ItemInstance).def === 'string' && !!ITEMS[(it as ItemInstance).def];
  const visit = (o: unknown): void => {
    if (!o || typeof o !== 'object') return;
    if (Array.isArray(o)) return o.forEach(visit);
    const rec = o as Record<string, unknown>;
    if (Array.isArray(rec.items) && typeof rec.w === 'number') rec.items = (rec.items as { item: unknown }[]).filter((p) => ok(p.item));
    if (rec.slots && typeof rec.slots === 'object')
      for (const [k, v] of Object.entries(rec.slots as Record<string, unknown>)) if (v && !ok(v)) (rec.slots as Record<string, unknown>)[k] = null;
    for (const v of Object.values(rec)) visit(v);
  };
  visit(out);
}

export function migrateProfile(raw: unknown): Profile {
  if (!raw || typeof raw !== 'object') return createProfile();
  const p = raw as Partial<Profile> & { version?: number };
  if (typeof p.version !== 'number' || !p.stash || !p.equipment) return createProfile(p.name);
  const out = p as Profile;
  if (out.version < 2) {
    // v1 → v2: melee slot, NPC relationships, companions.
    out.equipment.slots.melee ??= null;
    out.npcs ??= {};
    out.companion ??= null;
    out.companionEq ??= {};
    out.version = 2;
  }
  for (const id of Object.keys(NPCS)) out.npcs[id] ??= { ...newRelationship(), affinity: INITIAL_AFFINITY[id] ?? 0 };
  out.settings ??= { quality: 'auto', showPerf: false, volume: 0.7, difficulty: 'normal', autoHeal: true, nudity: 'nevernude' };
  out.settings.autoHeal ??= true;
  // Added without a version bump: older saves (no field) and anything unrecognised read as 'nevernude'.
  out.settings.nudity = tidyNudity(out.settings.nudity);
  if (out.version < 3) {
    // v2 → v3: secure container slot, difficulty, death grave.
    out.equipment.slots.secure ??= null;
    for (const eq of Object.values(out.companionEq ?? {})) eq.slots.secure ??= null;
    const hasSecure = !!out.equipment.slots.secure || out.stash.items.some((p) => getDef(p.item.def).category === 'secure');
    if (!hasSecure) out.equipment.slots.secure = createItem('sc_alpha');
    out.settings.difficulty ??= 'normal';
    out.grave ??= null;
    out.version = 3;
  }
  if (out.version < 4) {
    // v3 → v4: companion levels and wounds. A companion who died before this existed comes back wounded.
    out.companions ??= {};
    for (const [id, rel] of Object.entries(out.npcs)) {
      if (rel.dead && NPCS[id]?.canRecruit) {
        rel.dead = false;
        out.companions[id] = { xp: 0, wounded: 1 };
      }
    }
    out.version = 4;
  }
  if (out.version < 5) {
    // v4 → v5: AKs and the M4 are built from parts.
    rebuildGuns(out);
    out.version = 5;
  }
  if (out.version < 6) {
    // v5 → v6: pistols (slide, magazine; a revolver's cylinder).
    rebuildGuns(out);
    out.version = 6;
  }
  if (out.version < 7) {
    // v6 → v7: submachine guns.
    rebuildGuns(out);
    out.version = 7;
  }
  if (out.version < 8) {
    // v7 → v8: rifles and machine guns.
    rebuildGuns(out);
    out.version = 8;
  }
  if (out.version < 9) {
    // v8 → v9: clothes are items in four new slots. Everyone's kit gets the slots; you get dressed.
    const slots = (eq: Equipment | undefined) => {
      if (!eq?.slots) return;
      for (const sl of CLOTHING_SLOTS) eq.slots[sl] ??= null;
    };
    slots(out.equipment);
    for (const eq of Object.values(out.companionEq ?? {})) slots(eq);
    starterClothes(out.equipment);
    out.version = 9;
  }
  if (out.version < 10) {
    // v9 → v10: plate carriers hold a plate. Ones from before get their factory plate, as worn as they were.
    const visit = (o: unknown): void => {
      if (!o || typeof o !== 'object') return;
      if (Array.isArray(o)) return o.forEach(visit);
      const it = o as Partial<ItemInstance>;
      const armor = typeof it.def === 'string' && typeof it.uid === 'string' ? ITEMS[it.def]?.armor : undefined;
      if (armor?.plate && !it.mods?.plate) {
        const plate = createItem(armor.plate);
        const worn = Math.min(1, (it.dur ?? armor.durability) / armor.durability);
        plate.dur = Math.round(getDef(armor.plate).armor!.durability * worn);
        it.mods = { ...it.mods, plate };
        it.dur = Math.min(it.dur ?? armor.durability, armor.durability);
      }
      for (const v of Object.values(o)) visit(v);
    };
    visit(out);
    out.version = 10;
  }
  if (out.version < 11) {
    // v10 → v11: body shapes. An old survivor keeps the base body: the sex's 'average'.
    out.look ??= { ...DEFAULT_LOOK };
    out.version = 11;
  }
  if (out.version < 12) {
    // v11 → v12: many hairstyles and beards. The beard was true/false (true: the full beard).
    out.look ??= { ...DEFAULT_LOOK };
    out.look.beard = beardId(out.look.beard);
    out.version = 12;
  }
  if (out.version < 13) {
    // v12 → v13: the bust slider (the chest slider drove it before) and the many face sliders (new ones read 0).
    out.look ??= { ...DEFAULT_LOOK };
    const sex = out.look.sex === 'f' ? 'f' : 'm';
    if (out.look.shape && typeof out.look.shape === 'object') out.look.shape = resolveShape(sex, out.look.shape);
    if (out.look.face && typeof out.look.face === 'object') out.look.face = resolveFace(out.look.face);
    out.version = 13;
  }
  dropUnknownItems(out);
  out.companions ??= {};
  out.settings.difficulty ??= 'normal';
  out.grave ??= null;
  out.rev ??= 0;
  out.look ??= { ...DEFAULT_LOOK };
  if (out.look.sex !== 'f') out.look.sex = 'm';
  if (out.look.shape === undefined || (typeof out.look.shape === 'string' && !SHAPE_PRESETS[out.look.sex][out.look.shape])) out.look.shape = 'average';
  tidyLook(out.look);
  return out;
}

export function levelFromXp(xp: number): { level: number; into: number; next: number } {
  let level = 1;
  let need = 1000;
  let rest = xp;
  while (rest >= need) {
    rest -= need;
    level++;
    need = Math.round(need * 1.25);
  }
  return { level, into: rest, next: need };
}

/** Gear the NPC brings on a raid (persisted per companion so their kit carries over between raids). */
export function companionLoadout(profile: Profile, npcId: string): Equipment {
  const existing = profile.companionEq[npcId];
  if (existing && (existing.slots.primary || existing.slots.secondary)) return existing;
  const level = companionLevel(companionState(profile, npcId).xp).level;
  const eq = generateLoadout('raider', new Rng(`${profile.id}:${npcId}:${profile.stats.raids}`), gearTierFor(level));
  // Companions start a little lighter than raiders, each with their own kind of gun.
  eq.slots.backpack = null;
  const sig = COMPANION_GUN[npcId];
  if (sig) {
    const [gun, ammo, spare] = sig;
    eq.slots.primary = createItem(gun, { ammo: getDef(gun).weapon!.magSize, ammoType: ammo });
    const rounds = createItem(ammo, { stack: spare });
    if (!(eq.slots.rig?.grid && addItem(eq.slots.rig.grid, rounds))) addItem(eq.pockets, rounds);
  }
  if (npcId === 'lena') for (let i = 0; i < 2; i++) addItem(eq.pockets, createItem('bandage'));
  // Their own clothes, not the raider's uniform the loadout came with.
  if (OUTFITS[npcId]) dressOutfit(eq, OUTFITS[npcId]!);
  profile.companionEq[npcId] = eq;
  return eq;
}

/** Signature gun per companion: [weapon, ammo, spare rounds]. */
const COMPANION_GUN: Record<string, [string, string, number]> = {
  taras: ['mosin', 'a_54r', 30],
  yaryna: ['pp19', 'a_9x19', 90],
  ostap: ['mp133', 'a_12buck', 24],
  mykola: ['akm', 'a_762ps', 90],
};

/** Encounter NPC gear: whatever they were left with when you find them (not much). */
export function encounterLoadout(npcId: string): Equipment {
  const eq = createEquipment();
  if (npcId === 'taras') eq.slots.primary = createItem('mosin', { ammo: 0, ammoType: 'a_54r' });
  else if (npcId === 'ostap') eq.slots.primary = createItem('toz', { ammo: 2, ammoType: 'a_12buck' });
  else eq.slots.secondary = createItem('pm', { ammo: 3, ammoType: 'a_9x18' });
  if (npcId === 'lena') addItem(eq.pockets, createItem('roubles', { stack: 6000 }));
  if (npcId === 'yaryna') addItem(eq.pockets, createItem('flash'));
  return OUTFITS[npcId] ? dressOutfit(eq, OUTFITS[npcId]!) : eq;
}

export interface RaidSummary {
  xpGained: number;
  levelBefore: number;
  levelAfter: number;
  moneyFromItems: number;
  /** Loot moved from your gear into the stash (stash full → it stays on your gear). */
  toStash: ItemInstance[];
  /** Task progress made this raid. */
  taskNotes: string[];
}

/** Fold a finished raid back into the persistent profile. */
export function applyRaidResult(profile: Profile, result: RaidResult): RaidSummary {
  const levelBefore = levelFromXp(profile.xp).level;
  profile.stats.raids++;
  profile.stats.timePlayed += result.duration;
  const kills = Object.values(result.kills).reduce((a, b) => a + b, 0);
  profile.stats.kills += kills;
  if (result.status === 'extracted' && result.playerEq) {
    profile.stats.survived++;
    profile.equipment = result.playerEq;
    profile.stats.bestHaul = Math.max(profile.stats.bestHaul, result.valueOut - result.valueIn);
  } else {
    if (result.status === 'dead') profile.stats.deaths++;
    else profile.stats.mia++;
    profile.equipment = createEquipment();
  }
  // The secure container always comes home, with whatever is inside.
  if (result.secure) profile.equipment.slots.secure = result.secure;
  // Recovery grave: one attempt. Visiting the map uses it up; a new death replaces it.
  if (result.graveVisited) profile.grave = null;
  if (result.deathAt && (profile.settings.difficulty ?? 'normal') !== 'hard') profile.grave = { ...result.deathAt };
  profile.xp += result.xp;
  // Wounded companions who sat this raid out are one raid closer to fit.
  for (const [id, st] of Object.entries(profile.companions)) if (st.wounded > 0 && result.companion?.npcId !== id) st.wounded--;
  if (result.companion) {
    const id = result.companion.npcId;
    const rel = profile.npcs[id];
    const st = companionState(profile, id);
    const before = companionLevel(st.xp).level;
    st.xp += companionRaidXp(result.companion.alive, result.status === 'extracted', result.companion.kills ?? 0);
    const after = companionLevel(st.xp).level;
    if (result.companion.alive && result.companion.eq) {
      profile.companionEq[id] = result.companion.eq;
      if (rel && result.status === 'extracted') {
        rel.affinity = Math.min(100, rel.affinity + 4);
        if (!rel.flags.includes('at_base')) rel.flags.push('at_base');
      }
      if (after > before) upgradeCompanionGear(profile, id, after, profile.id);
    } else {
      // Carried back wounded: their kit stayed on the map, they sit out the next raid (or you pay the medic).
      st.wounded = 1;
      delete profile.companionEq[id];
      if (profile.companion === id) profile.companion = null;
    }
  }
  for (const id of result.metNpcs) if (profile.npcs[id]) profile.npcs[id]!.met = true;
  for (const id of result.deadNpcs) {
    if (result.companion?.npcId === id) continue; // a companion is wounded, not dead (above)
    const rel = profile.npcs[id];
    if (rel) rel.dead = true;
    if (profile.companion === id) profile.companion = null;
    delete profile.companionEq[id];
  }
  // Money items picked up in raid are deposited automatically.
  let moneyFromItems = 0;
  for (const g of carryGrids(profile.equipment))
    for (let i = g.items.length - 1; i >= 0; i--) {
      const it = g.items[i]!.item;
      if (getDef(it.def).category === 'money') {
        moneyFromItems += it.stack;
        g.items.splice(i, 1);
      }
    }
  profile.money += moneyFromItems;
  // Found-in-raid loot goes straight to the stash, so your kit comes back the way you packed it.
  const toStash: ItemInstance[] = [];
  if (result.status === 'extracted' && result.loot?.length) {
    const loot = new Set(result.loot);
    for (const g of carryGrids(profile.equipment))
      for (const p of [...g.items]) {
        if (!loot.has(p.item.uid)) continue;
        removeItem(g, p.item.uid);
        // Carried out alive: it counts as found in raid (task hand-ins need that).
        p.item.fir = true;
        if (addItem(profile.stash, p.item)) toStash.push(p.item);
        else g.items.push(p); // stash full: keep it where it was
      }
  }
  const taskNotes = applyRaidToTasks(profile, result, levelFromXp(profile.xp).level);
  profile.updatedAt = Date.now();
  return { xpGained: result.xp, levelBefore, levelAfter: levelFromXp(profile.xp).level, moneyFromItems, toStash, taskNotes };
}

/** True when the player has no weapon at all anywhere — they get a free survivor kit (every 10 min) to avoid a soft-lock. */
export function canClaimFreeKit(profile: Profile, now = Date.now()): boolean {
  const hasWeapon =
    SLOTS.some((s) => s !== 'melee' && profile.equipment.slots[s] && getDef(profile.equipment.slots[s]!.def).weapon) ||
    profile.stash.items.some((p) => getDef(p.item.def).weapon);
  return !hasWeapon && profile.money < 20000 && now - profile.lastFreeKit > 10 * 60 * 1000;
}

export function randomId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  return c?.randomUUID ? c.randomUUID() : `p-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
}
