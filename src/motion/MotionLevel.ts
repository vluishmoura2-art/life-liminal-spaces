import * as THREE from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';
import type { Physics } from '@/physics/Physics';
import type { MaterialLibrary } from '@/world/materials';
import type { Fixture, LightSystem } from '@/world/LightSystem';
import { MeshBatch, boxGeometry, cylinderGeometry, flatGeometry } from '@/world/geometry';
import { hash3, mulberry32 } from '@/world/rng';
import { CASTLE_GLASS, DAYLIGHT, HOUSE_KEYS, ROOF_KEYS } from './motionMaterials';

/** Lado de um chunk do mundo aberto (m). */
export const CHUNK = 48;
/** Centro do Castelo Transparente e a altura do platô onde ele está. */
export const CASTLE = new THREE.Vector3(0, 16, -520);
const CASTLE_PLATEAU = 62;
const CASTLE_HILL = 170;
const LOAD_DIST = 90;
const UNLOAD_DIST = 125;
/** Casa: largura (x), profundidade (z), pé-direito do térreo, altura das paredes externas. */
const HW = 10;
const HD = 9;
const H1 = 2.8;
const H2 = 5.6;
const T = 0.2;
const FLOOR = 0.15;
/** Profundidade da sala da frente (o quarto dos fundos não tem janelas). */
const FRONT_ROOM = 6;

export type Zone = 'SUBURB' | 'PARK' | 'CASTLE';
export type MotionEntry = 0 | 1 | 2 | '!' | 37 | 'menu';

/** Casa: retângulo, porta (fora/dentro) e pontos do lado de fora das janelas (onde as Animations espiam). */
export interface House {
  readonly x0: number;
  readonly z0: number;
  readonly x1: number;
  readonly z1: number;
  readonly dark: boolean;
  readonly doorOut: THREE.Vector3;
  readonly doorIn: THREE.Vector3;
  readonly peeks: { pos: THREE.Vector3; yaw: number }[];
}

export interface Pickup {
  readonly kind: 'water' | 'battery';
  readonly mesh: THREE.Object3D;
  readonly collider: RAPIER.Collider;
  taken: boolean;
}

/** Porão da casa escura: descer até o fundo leva ao Level 1 ou ao Level 2. */
export interface BasementExit {
  readonly x0: number;
  readonly z0: number;
  readonly x1: number;
  readonly z1: number;
  readonly to: 1 | 2;
}

interface Chunk {
  readonly key: number;
  readonly cx: number;
  readonly cz: number;
  readonly group: THREE.Group;
  readonly colliders: RAPIER.Collider[];
  readonly fixtures: Fixture[];
  readonly houses: House[];
  readonly pickups: Pickup[];
  readonly exits: BasementExit[];
  readonly windows: RAPIER.Collider[];
  readonly hotels: RAPIER.Collider[];
}

interface Rect {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
}

const key = (cx: number, cz: number): number => (cx + 32768) * 65536 + (cz + 32768);
const LAMP = new THREE.Color(1, 0.76, 0.4);
const UNIT_BOX = new THREE.BoxGeometry(1, 1, 1);
const FIXTURE_MAT = new THREE.MeshBasicMaterial({ color: 0xffffff });

function smooth(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

function valueNoise(x: number, z: number, salt: number): number {
  const xi = Math.floor(x);
  const zi = Math.floor(z);
  const fx = x - xi;
  const fz = z - zi;
  const sx = fx * fx * (3 - 2 * fx);
  const sz = fz * fz * (3 - 2 * fz);
  const a = hash3(xi, zi, salt);
  const b = hash3(xi + 1, zi, salt);
  const c = hash3(xi, zi + 1, salt);
  const d = hash3(xi + 1, zi + 1, salt);
  return (a + (b - a) * sx) * (1 - sz) + (c + (d - c) * sx) * sz;
}

/** Retângulo menos um buraco: até 4 retângulos. */
function subtract(r: Rect, h: Rect): Rect[] {
  if (h.x1 <= r.x0 || h.x0 >= r.x1 || h.z1 <= r.z0 || h.z0 >= r.z1) return [r];
  const out: Rect[] = [];
  if (h.z0 > r.z0) out.push({ x0: r.x0, z0: r.z0, x1: r.x1, z1: h.z0 });
  if (h.z1 < r.z1) out.push({ x0: r.x0, z0: h.z1, x1: r.x1, z1: r.z1 });
  const z0 = Math.max(r.z0, h.z0);
  const z1 = Math.min(r.z1, h.z1);
  if (h.x0 > r.x0) out.push({ x0: r.x0, z0, x1: h.x0, z1 });
  if (h.x1 < r.x1) out.push({ x0: h.x1, z0, x1: r.x1, z1 });
  return out;
}

/** Estrada sinuosa que sai do bairro e segue, ondulando entre as colinas, até o portão do castelo. */
export function roadX(z: number): number {
  const amp = 24 * smooth(-48, -120, z) * (1 - smooth(-420, -470, z));
  return 4 + amp * Math.sin((z + 48) / 64) + amp * 0.35 * Math.sin((z + 48) / 23);
}

/**
 * Level 94 — "Motion". Mundo aberto em chunks de 48 m: bairro suburbano de maquete (casas pastel
 * com interior), colinas gramadas e parques, o parquinho com a torre d'água e, no horizonte,
 * o Castelo Transparente sobre uma colina. Determinístico por partida (voltar leva ao mesmo lugar).
 */
export class MotionLevel {
  private readonly chunks = new Map<number, Chunk>();
  private readonly zones = new Map<number, Zone>();
  private readonly salt = Math.floor(Math.random() * 1e6);
  readonly windowColliders = new Set<number>();
  /** Janela do quarto de hotel dentro de uma casa (passagem para o Level 188). */
  readonly hotelColliders = new Set<number>();
  readonly pickupByCollider = new Map<number, Pickup>();
  /** Partes fixas (fora dos chunks): o castelo visto de longe e a passagem de chegada. */
  private readonly fixed = new THREE.Group();
  private readonly castleShards: THREE.Mesh[] = [];
  private castleColliders: RAPIER.Collider[] = [];
  private arrivalDoor: THREE.Object3D | null = null;
  private arrivalColliders: RAPIER.Collider[] = [];
  private arrivalAge = 0;

  constructor(
    private readonly scene: THREE.Scene,
    private readonly physics: Physics,
    private readonly lights: LightSystem,
    private readonly lib: MaterialLibrary,
    readonly entry: MotionEntry,
  ) {
    scene.add(this.fixed);
    this.buildCastleShell();
  }

  // ---------------------------------------------------------------- zonas e relevo

  zoneOf(cx: number, cz: number): Zone {
    const k = key(cx, cz);
    let z = this.zones.get(k);
    if (z) return z;
    const mx = (cx + 0.5) * CHUNK;
    const mz = (cz + 0.5) * CHUNK;
    if (Math.hypot(mx - CASTLE.x, mz - CASTLE.z) < CASTLE_HILL + 20) z = 'CASTLE';
    else if (Math.abs(cx) <= 1 && Math.abs(cz) <= 1) z = 'SUBURB';
    else if (cz <= -2 && cz >= -3 && Math.abs(cx) <= 1) z = 'PARK';
    else z = valueNoise(cx / 3.5, cz / 3.5, this.salt) < 0.5 ? 'SUBURB' : 'PARK';
    this.zones.set(k, z);
    return z;
  }

  /** Chunk com marco (parquinho + torre d'água): plano. */
  private landmark(cx: number, cz: number): boolean {
    if (cx === 0 && cz === -2) return true;
    return this.zoneOf(cx, cz) === 'PARK' && hash3(cx, cz, this.salt + 7) < 0.05;
  }

  private hilly(cx: number, cz: number): boolean {
    return this.zoneOf(cx, cz) !== 'SUBURB' && !this.landmark(cx, cz);
  }

  private cornerWeight(i: number, j: number): number {
    return this.hilly(i - 1, j - 1) && this.hilly(i, j - 1) && this.hilly(i - 1, j) && this.hilly(i, j) ? 1 : 0;
  }

  /** Altura do chão (colinas suaves; o bairro e os marcos são planos; o castelo fica num platô). */
  heightAt(x: number, z: number): number {
    const gx = x / CHUNK;
    const gz = z / CHUNK;
    const i = Math.floor(gx);
    const j = Math.floor(gz);
    const fx = gx - i;
    const fz = gz - j;
    const w00 = this.cornerWeight(i, j);
    const w10 = this.cornerWeight(i + 1, j);
    const w01 = this.cornerWeight(i, j + 1);
    const w11 = this.cornerWeight(i + 1, j + 1);
    const sx = fx * fx * (3 - 2 * fx);
    const sz = fz * fz * (3 - 2 * fz);
    const w = (w00 + (w10 - w00) * sx) * (1 - sz) + (w01 + (w11 - w01) * sx) * sz;
    let h = 0;
    if (w > 0) {
      const n = 0.6 * valueNoise(x / 70, z / 70, this.salt + 1) + 0.3 * valueNoise(x / 31, z / 31, this.salt + 2) + 0.1 * valueNoise(x / 13, z / 13, this.salt + 3);
      h = w * 11 * n * n;
    }
    const d = Math.hypot(x - CASTLE.x, z - CASTLE.z);
    const plateau = 1 - smooth(CASTLE_PLATEAU, CASTLE_PLATEAU + 30, d);
    const hill = CASTLE.y * (1 - smooth(CASTLE_PLATEAU, CASTLE_HILL, d));
    return h * (1 - plateau) + hill;
  }

  // ---------------------------------------------------------------- chegada e câmera do menu

  spawn(): { x: number; y: number; z: number; yaw: number } {
    switch (this.entry) {
      case 0:
        return { x: 20, y: this.heightAt(20, -62), z: -62, yaw: 0 };
      case '!': {
        const x = -26;
        const z = -128;
        return { x, y: this.heightAt(x, z) + 0.05, z, yaw: 0.25 };
      }
      case 2:
        return { x: 4, y: 0.02, z: 26.6, yaw: 0 };
      case 37:
        return { x: 18, y: FLOOR + 0.02, z: 17.6, yaw: 0 };
      default:
        return { x: 4, y: 0.02, z: 30, yaw: 0 };
    }
  }

  feedSpot(): { x: number; z: number; h: number; yaw: number; pitch: number } {
    return { x: 9.5, z: 44, h: 3.6, yaw: 0.06, pitch: -0.07 };
  }

  // ---------------------------------------------------------------- streaming

  update(pos: THREE.Vector3, budget = 1): void {
    const pcx = Math.floor(pos.x / CHUNK);
    const pcz = Math.floor(pos.z / CHUNK);
    const wanted: [number, number, number][] = [];
    for (let dz = -3; dz <= 3; dz++) {
      for (let dx = -3; dx <= 3; dx++) {
        const cx = pcx + dx;
        const cz = pcz + dz;
        if (this.chunks.has(key(cx, cz))) continue;
        const d = this.distToChunk(pos, cx, cz);
        if (d < LOAD_DIST) wanted.push([cx, cz, d]);
      }
    }
    wanted.sort((a, b) => a[2] - b[2]);
    let built = 0;
    for (const [cx, cz, d] of wanted) {
      if (built >= budget && d > 4) break;
      this.build(cx, cz);
      built++;
    }
    for (const c of [...this.chunks.values()]) if (this.distToChunk(pos, c.cx, c.cz) > UNLOAD_DIST) this.unload(c);
    // perto do castelo: colliders e interior
    const near = Math.hypot(pos.x - CASTLE.x, pos.z - CASTLE.z) < 160;
    if (near && !this.castleColliders.length) this.buildCastleColliders();
    else if (!near && this.castleColliders.length) {
      this.physics.removeColliders(this.castleColliders);
      this.castleColliders = [];
    }
  }

  /** Animação do castelo (fragmentos flutuando) e da porta de chegada sumindo. */
  animate(dt: number, time: number, night: number): void {
    (CASTLE_GLASS.uniforms.uNight as THREE.IUniform).value = night;
    (CASTLE_GLASS.uniforms.uTime as THREE.IUniform).value = time;
    this.castleShards.forEach((s, i) => {
      const a = time * 0.05 + (i / this.castleShards.length) * Math.PI * 2;
      s.position.set(CASTLE.x + Math.cos(a) * (22 + i * 3), CASTLE.y + 70 + Math.sin(time * 0.3 + i) * 4 + i * 5, CASTLE.z + Math.sin(a) * (22 + i * 3));
      s.rotation.set(time * 0.2 + i, time * 0.13, 0);
    });
    // Level !: a porta verde se fecha e desaparece atrás do jogador
    if (this.arrivalDoor && this.entry === '!') {
      this.arrivalAge += dt;
      const k = smooth(2.5, 4.5, this.arrivalAge);
      this.arrivalDoor.scale.setScalar(Math.max(0.001, 1 - k));
      if (k >= 1) {
        this.arrivalDoor.removeFromParent();
        this.arrivalDoor = null;
        this.physics.removeColliders(this.arrivalColliders);
        this.arrivalColliders = [];
      }
    }
  }

  houseAt(x: number, z: number): House | null {
    const c = this.chunks.get(key(Math.floor(x / CHUNK), Math.floor(z / CHUNK)));
    if (!c) return null;
    for (const h of c.houses) if (x > h.x0 && x < h.x1 && z > h.z0 && z < h.z1) return h;
    return null;
  }

  *houses(): Generator<House> {
    for (const c of this.chunks.values()) yield* c.houses;
  }

  *exits(): Generator<BasementExit> {
    for (const c of this.chunks.values()) yield* c.exits;
  }

  /** Superfície sob os pés (som dos passos). */
  surfaceAt(x: number, z: number, y: number): 'grass' | 'asphalt' | 'wood' {
    if (this.houseAt(x, z) && y > FLOOR - 0.05) return 'wood';
    if (Math.hypot(x - CASTLE.x, z - CASTLE.z) < 45) return 'asphalt';
    const cx = Math.floor(x / CHUNK);
    const cz = Math.floor(z / CHUNK);
    if (this.zoneOf(cx, cz) === 'SUBURB') {
      const lx = x - cx * CHUNK;
      const lz = z - cz * CHUNK;
      return lx < 10 || lz < 10 || lx > 46 || lz > 46 ? 'asphalt' : 'grass';
    }
    return Math.abs(x - roadX(z)) < 4 && z < -40 && z > -480 ? 'asphalt' : 'grass';
  }

  dispose(): void {
    for (const c of [...this.chunks.values()]) this.unload(c);
    this.physics.removeColliders(this.castleColliders);
    this.physics.removeColliders(this.arrivalColliders);
    this.castleColliders = [];
    this.arrivalColliders = [];
    this.fixed.removeFromParent();
    this.fixed.traverse((o) => {
      if (o instanceof THREE.Mesh && o.geometry !== UNIT_BOX) o.geometry.dispose();
    });
  }

  private distToChunk(pos: THREE.Vector3, cx: number, cz: number): number {
    const x0 = cx * CHUNK;
    const z0 = cz * CHUNK;
    return Math.hypot(Math.max(x0 - pos.x, 0, pos.x - (x0 + CHUNK)), Math.max(z0 - pos.z, 0, pos.z - (z0 + CHUNK)));
  }

  private build(cx: number, cz: number): void {
    const b = new ChunkBuilder(this, this.physics, this.lib, cx, cz, mulberry32(Math.floor(hash3(cx, cz, this.salt) * 2 ** 31)));
    const zone = this.zoneOf(cx, cz);
    if (zone === 'SUBURB') b.suburb();
    else b.park(zone === 'CASTLE', this.landmark(cx, cz));
    b.road();
    // a passagem de chegada fica no chunk onde o jogador aparece
    const [ax, az] = this.entry === 0 ? [0, -2] : this.entry === '!' ? [-1, -3] : [0, 0];
    if (cx === ax && cz === az)
      b.arrival(this.entry, (door, colliders) => {
        this.arrivalDoor = door;
        this.arrivalColliders = colliders;
      });
    const group = b.batch.build((m) => this.lib.get(m));
    for (const o of b.extra) group.add(o);
    const fixtures = b.makeFixtures(group);
    group.name = `motion ${cx},${cz} ${zone}`;
    this.scene.add(group);
    for (const f of fixtures) this.lights.add(f);
    for (const w of b.windows) this.windowColliders.add(w.handle);
    for (const h of b.hotels) this.hotelColliders.add(h.handle);
    for (const p of b.pickups) this.pickupByCollider.set(p.collider.handle, p);
    const k = key(cx, cz);
    this.chunks.set(k, { key: k, cx, cz, group, colliders: b.colliders, fixtures, houses: b.houses, pickups: b.pickups, exits: b.exits, windows: b.windows, hotels: b.hotels });
  }

  private unload(c: Chunk): void {
    this.scene.remove(c.group);
    c.group.traverse((o) => {
      if (o instanceof THREE.Mesh && o.geometry !== UNIT_BOX) o.geometry.dispose();
    });
    this.physics.removeColliders(c.colliders);
    this.lights.remove(c.fixtures);
    for (const w of c.windows) this.windowColliders.delete(w.handle);
    for (const h of c.hotels) this.hotelColliders.delete(h.handle);
    for (const p of c.pickups) this.pickupByCollider.delete(p.collider.handle);
    this.chunks.delete(c.key);
  }

  // ---------------------------------------------------------------- Castelo Transparente

  /** Forma do castelo: [cx, y0, cz, w, h, d] (caixas) para o visual e os colliders. */
  private castleBoxes(): [number, number, number, number, number, number][] {
    const { x, y, z } = CASTLE;
    const R = 42;
    const wallH = 16;
    const boxes: [number, number, number, number, number, number][] = [];
    // muralha com portão ao sul (8 m de largura)
    boxes.push([x, y, z - R, R * 2, wallH, 2]);
    boxes.push([x - R, y, z, 2, wallH, R * 2]);
    boxes.push([x + R, y, z, 2, wallH, R * 2]);
    const side = (R - 4) / 2 + 4;
    boxes.push([x - side, y, z + R, R - 4, wallH, 2]);
    boxes.push([x + side, y, z + R, R - 4, wallH, 2]);
    boxes.push([x, y + 11, z + R, 8, wallH - 11, 2]);
    // torre de menagem (salão principal): paredes ocas, entrada ao sul
    const kx = 14;
    const kz0 = z - 25;
    const kz1 = z + 22;
    const kh = 36;
    boxes.push([x - kx, y, (kz0 + kz1) / 2, 1.5, kh, kz1 - kz0]);
    boxes.push([x + kx, y, (kz0 + kz1) / 2, 1.5, kh, kz1 - kz0]);
    boxes.push([x, y, kz0, kx * 2, kh, 1.5]);
    boxes.push([x - (kx + 3) / 2, y, kz1, kx - 3, kh, 1.5]);
    boxes.push([x + (kx + 3) / 2, y, kz1, kx - 3, kh, 1.5]);
    boxes.push([x, y + 9, kz1, 6, kh - 9, 1.5]);
    boxes.push([x, y + kh, (kz0 + kz1) / 2, kx * 2, 1.2, kz1 - kz0]);
    return boxes;
  }

  private buildCastleShell(): void {
    const batch = new MeshBatch();
    for (const [x, y, z, w, h, d] of this.castleBoxes()) batch.add('glass', new THREE.BoxGeometry(w, h, d), x, y + h / 2, z);
    const { x, y, z } = CASTLE;
    for (const sx of [-42, 42]) {
      for (const sz of [-42, 42]) {
        batch.add('glass', new THREE.CylinderGeometry(6, 6.5, 44, 16, 1, false), x + sx, y + 22, z + sz);
        batch.add('glass', new THREE.ConeGeometry(8, 18, 16), x + sx, y + 53, z + sz);
      }
    }
    for (const sx of [-14, 14]) {
      for (const sz of [-25, 22]) {
        batch.add('glass', new THREE.CylinderGeometry(3, 3, 14, 12, 1, false), x + sx, y + 43, z + sz);
        batch.add('glass', new THREE.ConeGeometry(4, 10, 12), x + sx, y + 55, z + sz);
      }
    }
    batch.add('glass', new THREE.CylinderGeometry(5, 7, 36, 18, 1, false), x, y + 55, z - 2);
    batch.add('glass', new THREE.ConeGeometry(7.5, 40, 18), x, y + 93, z - 2);
    const shell = batch.build(() => CASTLE_GLASS, false);
    shell.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.castShadow = false;
        o.receiveShadow = false;
        o.renderOrder = 2;
        o.frustumCulled = false;
      }
    });
    this.fixed.add(shell);
    // piso do salão e a passagem iluminada no fundo
    const floor = new THREE.Mesh(flatGeometry(26, 45, this.lib.tile('mCastleFloor'), true), this.lib.get('mCastleFloor'));
    floor.position.set(x, y + 0.03, z - 1.5);
    this.fixed.add(floor);
    const portal = new THREE.Mesh(new THREE.PlaneGeometry(5, 8), DAYLIGHT);
    portal.position.set(x, y + 4, z - 24.2);
    this.fixed.add(portal);
    for (let i = 0; i < 5; i++) {
      const s = new THREE.Mesh(new THREE.OctahedronGeometry(3 + i * 0.8, 0), CASTLE_GLASS);
      s.renderOrder = 2;
      s.frustumCulled = false;
      this.castleShards.push(s);
      this.fixed.add(s);
    }
  }

  private buildCastleColliders(): void {
    for (const [x, y, z, w, h, d] of this.castleBoxes()) this.castleColliders.push(this.physics.addStaticBox({ x, y: y + h / 2, z }, { x: w / 2, y: h / 2, z: d / 2 }));
    const { x, y, z } = CASTLE;
    for (const sx of [-42, 42]) for (const sz of [-42, 42]) this.castleColliders.push(this.physics.addStaticBox({ x: x + sx, y: y + 22, z: z + sz }, { x: 6, y: 22, z: 6 }));
  }

  /** O fundo do salão principal do castelo (atravessar = fim). */
  castleExit(pos: THREE.Vector3): boolean {
    return Math.abs(pos.x - CASTLE.x) < 3 && pos.z < CASTLE.z - 22 && pos.z > CASTLE.z - 25 && pos.y > CASTLE.y - 1;
  }

  /** Dentro da muralha do castelo. */
  insideCastle(pos: THREE.Vector3): boolean {
    return Math.abs(pos.x - CASTLE.x) < 41 && Math.abs(pos.z - CASTLE.z) < 41;
  }
}

/** Monta um chunk: geometria mesclada por material, colliders, postes, casas e saídas. */
class ChunkBuilder {
  readonly batch = new MeshBatch();
  readonly colliders: RAPIER.Collider[] = [];
  readonly extra: THREE.Object3D[] = [];
  readonly houses: House[] = [];
  readonly pickups: Pickup[] = [];
  readonly exits: BasementExit[] = [];
  readonly windows: RAPIER.Collider[] = [];
  readonly hotels: RAPIER.Collider[] = [];
  private readonly lamps: { pos: THREE.Vector3; brightness: number }[] = [];
  private readonly ox: number;
  private readonly oz: number;
  private readonly trees: [number, number][] = [];

  constructor(
    private readonly level: MotionLevel,
    private readonly physics: Physics,
    private readonly lib: MaterialLibrary,
    private readonly cx: number,
    private readonly cz: number,
    private readonly rand: () => number,
  ) {
    this.ox = cx * CHUNK;
    this.oz = cz * CHUNK;
  }

  // ---------------------------------------------------------------- helpers (coordenadas de mundo)

  private box(k: string, w: number, h: number, d: number, x: number, y: number, z: number, collide = true, rotY = 0): RAPIER.Collider | null {
    this.batch.add(k, boxGeometry(w, h, d, this.lib.tile(k)), x, y, z, rotY);
    if (!collide) return null;
    const c = this.physics.addStaticBox({ x, y, z }, { x: w / 2, y: h / 2, z: d / 2 }, rotY);
    this.colliders.push(c);
    return c;
  }

  /** Caixa entre cantos (mundo) e alturas. */
  private block(k: string, x0: number, z0: number, x1: number, z1: number, y0: number, y1: number, collide = true): RAPIER.Collider | null {
    const ax = Math.min(x0, x1);
    const bx = Math.max(x0, x1);
    const az = Math.min(z0, z1);
    const bz = Math.max(z0, z1);
    return this.box(k, bx - ax, y1 - y0, bz - az, (ax + bx) / 2, (y0 + y1) / 2, (az + bz) / 2, collide);
  }

  private flat(k: string, r: Rect, y: number, up = true): void {
    this.batch.add(k, flatGeometry(r.x1 - r.x0, r.z1 - r.z0, this.lib.tile(k), up), (r.x0 + r.x1) / 2, y, (r.z0 + r.z1) / 2);
  }

  private groundCollider(r: Rect, top = 0): void {
    this.colliders.push(this.physics.addStaticBox({ x: (r.x0 + r.x1) / 2, y: top - 0.5, z: (r.z0 + r.z1) / 2 }, { x: (r.x1 - r.x0) / 2, y: 0.5, z: (r.z1 - r.z0) / 2 }));
  }

  private lamp(x: number, z: number, y = 0): void {
    this.box('darkMetal', 0.14, 4.8, 0.14, x, y + 2.4, z);
    this.box('mTrim', 0.55, 0.16, 0.35, x, y + 4.85, z, false);
    this.lamps.push({ pos: new THREE.Vector3(x, y + 4.72, z), brightness: 16 });
  }

  private tree(x: number, z: number, y: number, scale = 1): void {
    const s = scale * (0.85 + this.rand() * 0.4);
    this.batch.add('mTrunk', cylinderGeometry(0.17 * s, 2.2 * s, 1, 8), x, y + 1.1 * s, z);
    const crown = new THREE.SphereGeometry(1.7 * s, 16, 12);
    crown.scale(1, 0.92, 1);
    this.batch.add('mLeaf', crown, x, y + 2.2 * s + 1.4 * s, z);
    this.colliders.push(this.physics.addStaticBox({ x, y: y + 1.1 * s, z }, { x: 0.2 * s, y: 1.1 * s, z: 0.2 * s }));
    this.trees.push([x, z]);
  }

  makeFixtures(group: THREE.Group): Fixture[] {
    const n = this.lamps.length;
    if (!n) return [];
    const mesh = new THREE.InstancedMesh(UNIT_BOX, FIXTURE_MAT, n);
    mesh.frustumCulled = false;
    const m = new THREE.Matrix4();
    const fixtures: Fixture[] = [];
    this.lamps.forEach((l, i) => {
      mesh.setMatrixAt(i, m.compose(l.pos, new THREE.Quaternion(), new THREE.Vector3(0.42, 0.04, 0.26)));
      mesh.setColorAt(i, LAMP);
      fixtures.push({ pos: l.pos, color: LAMP, brightness: l.brightness, broken: false, dead: false, phase: hash3(this.cx, this.cz, i) * 100, mesh, index: i, power: 1, written: -1 });
    });
    mesh.instanceMatrix.needsUpdate = true;
    group.add(mesh);
    return fixtures;
  }

  // ---------------------------------------------------------------- bairro de maquete

  suburb(): void {
    const { ox, oz, rand } = this;
    const R = (x0: number, z0: number, x1: number, z1: number): Rect => ({ x0: ox + x0, z0: oz + z0, x1: ox + x1, z1: oz + z1 });
    // ruas lisas, sem faixas
    this.flat('mAsphalt', R(0, 0, 8, CHUNK), 0.001);
    this.flat('mAsphalt', R(8, 0, CHUNK, 8), 0.001);
    // calçadas elevadas
    const curb = 0.12;
    for (const r of [R(8, 8, 10, CHUNK), R(10, 8, CHUNK, 10), R(46, 10, CHUNK, CHUNK), R(10, 46, 46, CHUNK)]) {
      this.block('mSidewalk', r.x0, r.z0, r.x1, r.z1, 0, curb);
    }

    // casas: duas viradas para a rua do norte, duas para a do sul
    const slots: [number, number, 'n' | 's'][] = [
      [13, 14, 'n'],
      [31, 14, 'n'],
      [13, 33, 's'],
      [31, 33, 's'],
    ];
    const holes: Rect[] = [];
    const origin = this.cx === 0 && this.cz === 0;
    slots.forEach(([hx, hz, face], i) => {
      const dark = !origin && ((this.cx === -1 && this.cz === 0 && i === 3) || rand() < 0.1);
      const x0 = ox + hx;
      const z0 = oz + hz;
      // às vezes o quarto dos fundos é um quarto de hotel de verdade, com vista para o pátio do Level 188
      const hotel = !dark && !origin && ((this.cx === 1 && this.cz === 0 && i === 0) || rand() < 0.07);
      this.house(x0, z0, face, Math.floor(rand() * HOUSE_KEYS.length), dark, hotel);
      holes.push({ x0, z0, x1: x0 + HW, z1: z0 + HD });
      // caminho até a porta, árvore e caixa de correio no jardim
      const doorX = x0 + HW / 2;
      if (face === 'n') this.flat('mSidewalk', { x0: doorX - 0.7, z0: oz + 10, x1: doorX + 0.7, z1: z0 - 0.8 }, 0.004);
      else this.flat('mSidewalk', { x0: doorX - 0.7, z0: z0 + HD + 0.8, x1: doorX + 0.7, z1: oz + 46 }, 0.004);
      const yardZ = face === 'n' ? oz + 11.6 : oz + 44.4;
      if (!dark) this.tree(x0 + (rand() < 0.5 ? 1.6 : HW - 1.6), yardZ, 0);
      this.box('darkMetal', 0.08, 1.0, 0.08, doorX + 1.8, 0.5, face === 'n' ? oz + 10.8 : oz + 45.2, false);
      this.box(HOUSE_KEYS[(i + 2) % HOUSE_KEYS.length] ?? 'mTrim', 0.3, 0.25, 0.45, doorX + 1.8, 1.1, face === 'n' ? oz + 10.8 : oz + 45.2, false);
    });

    // gramado + chão (com buraco sob as casas: o piso delas e os porões ficam no lugar)
    let lawn: Rect[] = [R(10, 10, 46, 46)];
    for (const h of holes) lawn = lawn.flatMap((r) => subtract(r, h));
    for (const r of lawn) this.flat('mGrass', r, 0.002);
    let ground: Rect[] = [R(0, 0, CHUNK, CHUNK)];
    for (const h of holes) ground = ground.flatMap((r) => subtract(r, h));
    for (const r of ground) this.groundCollider(r);

    // postes esparsos
    this.lamp(ox + 9, oz + 20, curb);
    this.lamp(ox + 30, oz + 9, curb);
    if (rand() < 0.5) this.lamp(ox + 47, oz + 38, curb);
  }

  /**
   * Casa de dois andares (só o térreo é acessível): sala da frente com janelas, quarto dos fundos
   * sem janelas (o melhor esconderijo), móveis simples e estáticos. A "casa escura" não tem móveis,
   * só um alçapão com escada para o porão.
   */
  private house(x0: number, z0: number, face: 'n' | 's', color: number, dark: boolean, hotel = false): void {
    const wallKey = HOUSE_KEYS[color] ?? 'mHouse0';
    const roofKey = ROOF_KEYS[color % ROOF_KEYS.length] ?? 'mRoof0';
    const inner = dark ? 'mDark' : 'mInterior';
    const glass = dark ? 'mWindowBlack' : 'mWindow';
    // u: 0..HW ao longo de x; v: 0 (frente) .. HD (fundos)
    const X = (u: number) => x0 + u;
    const Z = (v: number) => (face === 'n' ? z0 + v : z0 + HD - v);
    const yaw = face === 'n' ? 0 : Math.PI;
    const B = (k: string, u0: number, v0: number, u1: number, v1: number, y0: number, y1: number, collide = true) => this.block(k, X(u0), Z(v0), X(u1), Z(v1), y0, y1, collide);

    type Opening = { c: number; w: number; y0: number; y1: number; glass: boolean };
    /** Parede ao longo de u (fixa em v0..v1) ou ao longo de v (fixa em u0..u1), com aberturas. */
    const wall = (alongU: boolean, f0: number, f1: number, a0: number, a1: number, h: number, ops: Opening[], k: string) => {
      const piece = (s0: number, s1: number, y0: number, y1: number, key2 = k, collide = true) => {
        if (s1 - s0 < 0.01 || y1 - y0 < 0.01) return null;
        return alongU ? B(key2, s0, f0, s1, f1, y0, y1, collide) : B(key2, f0, s0, f1, s1, y0, y1, collide);
      };
      let cur = a0;
      for (const o of [...ops].sort((p, q) => p.c - q.c)) {
        const s0 = o.c - o.w / 2;
        const s1 = o.c + o.w / 2;
        piece(cur, s0, 0, h);
        piece(s0, s1, 0, o.y0);
        piece(s0, s1, o.y1, h);
        if (o.glass) {
          const mid = (f0 + f1) / 2;
          const c = alongU ? B(glass, s0, mid - 0.02, s1, mid + 0.02, o.y0, o.y1) : B(glass, mid - 0.02, s0, mid + 0.02, s1, o.y0, o.y1);
          if (c) this.windows.push(c);
          // moldura branca
          if (alongU) {
            B('mTrim', s0 - 0.08, f0 - 0.04, s1 + 0.08, f0, o.y0 - 0.1, o.y0, false);
            B('mTrim', s0 - 0.08, f0 - 0.04, s1 + 0.08, f0, o.y1, o.y1 + 0.1, false);
          } else {
            B('mTrim', f0 - 0.04, s0 - 0.08, f0, s1 + 0.08, o.y0 - 0.1, o.y0, false);
            B('mTrim', f0 - 0.04, s0 - 0.08, f0, s1 + 0.08, o.y1, o.y1 + 0.1, false);
          }
        }
        cur = s1;
      }
      piece(cur, a1, 0, h);
    };
    const win = (c: number): Opening => ({ c, w: 1.4, y0: 0.95, y1: 2.1, glass: true });
    // piso (com alçapão na casa escura)
    const hole = { u0: 0.6, v0: 1.0, u1: 1.8, v1: 4.6 };
    if (dark) {
      for (const r of subtract({ x0: 0, z0: 0, x1: HW, z1: HD }, { x0: hole.u0, z0: hole.v0, x1: hole.u1, z1: hole.v1 })) B('mDark', r.x0, r.z0, r.x1, r.z1, -0.1, FLOOR);
    } else {
      B('mTrim', 0, 0, HW, HD, -0.1, FLOOR);
      this.batch.add('mFloorWood', flatGeometry(HW - 2 * T, HD - 2 * T, this.lib.tile('mFloorWood'), true), X(HW / 2), FLOOR + 0.004, Z(HD / 2));
    }
    // paredes externas: frente (porta + 2 janelas), laterais (1 janela na sala), fundos lisos
    wall(true, 0, T, 0, HW, H2, [{ c: HW / 2, w: 1.1, y0: 0, y1: 2.25, glass: false }, win(2.4), win(7.6)], wallKey);
    wall(true, HD - T, HD, 0, HW, H2, [], wallKey);
    wall(false, 0, T, T, HD - T, H2, [win(3.2)], wallKey);
    wall(false, HW - T, HW, T, HD - T, H2, [win(3.2)], wallKey);
    // divisória com passagem para o quarto dos fundos
    wall(true, FRONT_ROOM, FRONT_ROOM + 0.12, T, HW - T, H1, [{ c: 7.6, w: 1.0, y0: 0, y1: 2.2, glass: false }], inner);
    // forro, laje do 2º andar, beiral, telhado de quatro águas e chaminé
    this.batch.add(inner, flatGeometry(HW - 2 * T, HD - 2 * T, 1, false), X(HW / 2), H1, Z(HD / 2));
    B('mTrim', -0.35, -0.35, HW + 0.35, HD + 0.35, H2, H2 + 0.18, false);
    B('mTrim', -0.04, -0.04, HW + 0.04, HD + 0.04, H1, H1 + 0.18, false);
    const s = Math.SQRT2;
    const roof = new THREE.ConeGeometry(1, 2.6, 4);
    roof.rotateY(Math.PI / 4);
    roof.scale((HW + 0.9) / s, 1, (HD + 0.9) / s);
    this.batch.add(roofKey, roof, X(HW / 2), H2 + 0.18 + 1.3, Z(HD / 2));
    B(roofKey, 7.2, 6.4, 8.0, 7.2, H2, H2 + 2.6, false);
    // janelas do 2º andar (só fachada) e porta aberta
    for (const u of [2.4, 5, 7.6]) B('mWindowBlack', u - 0.65, -0.03, u + 0.65, 0, 3.5, 4.6, false);
    B('mTrim', HW / 2 - 0.65, -0.05, HW / 2 + 0.65, 0.02, 2.25, 2.37, false);
    B('mTrim', HW / 2 + 0.55, T, HW / 2 + 0.6, T + 1.0, FLOOR, 2.2, false);
    // degrau e toldo
    B('mTrim', HW / 2 - 0.9, -0.8, HW / 2 + 0.9, 0, 0, FLOOR);
    B(roofKey, HW / 2 - 1.1, -1.0, HW / 2 + 1.1, 0, 2.55, 2.65, false);

    const peeks: { pos: THREE.Vector3; yaw: number }[] = [
      { pos: new THREE.Vector3(X(2.4), 0, Z(-0.9)), yaw },
      { pos: new THREE.Vector3(X(7.6), 0, Z(-0.9)), yaw },
      { pos: new THREE.Vector3(X(-0.9), 0, Z(3.2)), yaw: face === 'n' ? -Math.PI / 2 : -Math.PI / 2 },
      { pos: new THREE.Vector3(X(HW + 0.9), 0, Z(3.2)), yaw: Math.PI / 2 },
    ];
    this.houses.push({
      x0: Math.min(X(0), X(HW)),
      z0: Math.min(Z(0), Z(HD)),
      x1: Math.max(X(0), X(HW)),
      z1: Math.max(Z(0), Z(HD)),
      dark,
      doorOut: new THREE.Vector3(X(HW / 2), 0, Z(-1.4)),
      doorIn: new THREE.Vector3(X(HW / 2), FLOOR, Z(1.4)),
      peeks,
    });

    if (dark) {
      // forro interno das paredes em preto (por dentro não há nada)
      B('mDark', T, T, T + 0.01, HD - T, FLOOR, H1, false);
      B('mDark', HW - T - 0.01, T, HW - T, HD - T, FLOOR, H1, false);
      B('mDark', T, HD - T - 0.01, HW - T, HD - T, FLOOR, H1, false);
      B('mDark', T, T, HW / 2 - 0.55, T + 0.01, FLOOR, H1, false);
      B('mDark', HW / 2 + 0.55, T, HW - T, T + 0.01, FLOOR, H1, false);
      B('mDark', HW / 2 - 0.55, T, HW / 2 + 0.55, T + 0.01, 2.25, H1, false);
      // escada para o porão e o porão escuro embaixo da casa
      const steps = 12;
      for (let k = 0; k < steps; k++) {
        const top = FLOOR - 0.25 * (k + 1);
        B('mDark', hole.u0, hole.v0 + k * 0.3, hole.u1, hole.v0 + (k + 1) * 0.3, -3.2, top);
      }
      B('mDark', 0, 0, HW, HD, -3.4, -3.0);
      B('mDark', 0, 0, 0.3, HD, -3.0, -0.1);
      B('mDark', HW - 0.3, 0, HW, HD, -3.0, -0.1);
      B('mDark', 0, 0, HW, 0.3, -3.0, -0.1);
      B('mDark', 0, HD - 0.3, HW, HD, -3.0, -0.1);
      this.exits.push({ x0: Math.min(X(0), X(HW)), z0: Math.min(Z(0), Z(HD)), x1: Math.max(X(0), X(HW)), z1: Math.max(Z(0), Z(HD)), to: this.rand() < 0.5 ? 1 : 2 });
      return;
    }

    // ---- móveis simples, estáticos (sala da frente)
    const fabric = this.rand() < 0.5 ? 'mFabric' : 'mFabric2';
    B(fabric, 0.4, 1.4, 1.3, 3.6, FLOOR, FLOOR + 0.45);
    B(fabric, 0.25, 1.4, 0.45, 3.6, FLOOR, FLOOR + 0.95);
    B('wood', 1.9, 2.0, 2.6, 3.0, FLOOR, FLOOR + 0.4);
    B('darkMetal', 3.6, 0.25, 4.6, 0.6, FLOOR, FLOOR + 0.55, false);
    B('mWindowBlack', 3.65, 0.3, 4.55, 0.55, FLOOR + 0.55, FLOOR + 1.15, false);
    // mesa de jantar com cadeiras
    const tu = 7.2;
    const tv = 3.4;
    B('wood', tu - 0.8, tv - 0.5, tu + 0.8, tv + 0.5, FLOOR + 0.72, FLOOR + 0.78);
    for (const [du, dv] of [
      [-0.7, -0.4],
      [0.7, -0.4],
      [-0.7, 0.4],
      [0.7, 0.4],
    ] as const)
      B('wood', tu + du - 0.04, tv + dv - 0.04, tu + du + 0.04, tv + dv + 0.04, FLOOR, FLOOR + 0.72, false);
    this.colliders.push(this.physics.addStaticBox({ x: X(tu), y: FLOOR + 0.4, z: Z(tv) }, { x: 0.8, y: 0.4, z: 0.5 }));
    for (const dv of [-0.85, 0.85]) {
      B('wood', tu - 0.22, tv + dv - 0.22, tu + 0.22, tv + dv + 0.22, FLOOR + 0.42, FLOOR + 0.46, false);
      B('wood', tu - 0.22, tv + dv * 1.22 - 0.03, tu + 0.22, tv + dv * 1.22 + 0.03, FLOOR + 0.46, FLOOR + 0.95, false);
    }
    // estante
    B('wood', HW - T - 0.4, 4.4, HW - T, 5.8, FLOOR, FLOOR + 1.9);
    if (hotel) {
      // quarto dos fundos: por dentro, um quarto de hotel real — carpete, papel de parede gasto,
      // cama de casal e uma janela na parede dos fundos dando para o pátio do Level 188
      const v0 = FRONT_ROOM + 0.12;
      const v1 = HD - T;
      this.batch.add('cCarpet', flatGeometry(HW - 2 * T, v1 - v0, this.lib.tile('cCarpet'), true), X(HW / 2), FLOOR + 0.008, Z((v0 + v1) / 2));
      B('cHotelWall', T, v0, T + 0.012, v1, FLOOR, H1, false);
      B('cHotelWall', HW - T - 0.012, v0, HW - T, v1, FLOOR, H1, false);
      B('cHotelWall', T, v1 - 0.012, 3.3, v1, FLOOR, H1, false);
      B('cHotelWall', 5.7, v1 - 0.012, HW - T, v1, FLOOR, H1, false);
      B('cHotelWall', 3.3, v1 - 0.012, 5.7, v1, FLOOR, FLOOR + 0.8, false);
      B('cHotelWall', 3.3, v1 - 0.012, 5.7, v1, FLOOR + 2.4, H1, false);
      const view = B('mDark', 3.4, v1 - 0.03, 5.6, v1 - 0.01, FLOOR + 0.8, FLOOR + 2.4);
      if (view) this.hotels.push(view);
      // a vista do pátio (plano com UV 0..1 virado para dentro do quarto)
      this.batch.add('cCourtView', new THREE.PlaneGeometry(2.2, 1.6), X(4.5), FLOOR + 1.6, Z(v1 - 0.035), face === 'n' ? Math.PI : 0);
      B('mTrim', 3.3, v1 - 0.08, 5.7, v1, FLOOR + 0.72, FLOOR + 0.8, false);
      B('cBedding', 0.4, v0 + 0.2, 2.2, v0 + 2.4, FLOOR, FLOOR + 0.55);
      B('wood', 0.3, v0 + 0.1, 2.3, v0 + 0.2, FLOOR, FLOOR + 1.1, false);
      B('wood', 2.35, v0 + 0.15, 2.8, v0 + 0.6, FLOOR, FLOOR + 0.55);
      B('cWarmLight', 2.47, v0 + 0.27, 2.68, v0 + 0.48, FLOOR + 0.6, FLOOR + 0.85, false);
    } else {
      // quarto dos fundos: cama, criado-mudo, guarda-roupa
      B(fabric, 0.4, 6.3, 2.0, HD - T, FLOOR, FLOOR + 0.5);
      B('mTrim', 0.4, HD - T - 0.15, 2.0, HD - T, FLOOR + 0.5, FLOOR + 1.0, false);
      B('wood', 2.1, HD - T - 0.5, 2.6, HD - T, FLOOR, FLOOR + 0.5);
      B('wood', 4.5, HD - T - 0.6, 6.3, HD - T, FLOOR, FLOOR + 2.0);
    }

    // suprimentos em cima da mesa
    if (this.rand() < 0.45) {
      const kind: Pickup['kind'] = this.rand() < 0.6 ? 'water' : 'battery';
      const item = new THREE.Mesh(
        kind === 'water' ? new THREE.CylinderGeometry(0.045, 0.05, 0.24, 12) : new THREE.BoxGeometry(0.12, 0.06, 0.08),
        this.lib.get(kind === 'water' ? 'mWindow' : 'mToyYellow'),
      );
      const y = FLOOR + 0.78 + (kind === 'water' ? 0.12 : 0.03);
      item.position.set(X(tu + 0.3), y, Z(tv));
      this.extra.push(item);
      const collider = this.physics.addStaticBox({ x: X(tu + 0.3), y, z: Z(tv) }, { x: 0.12, y: 0.13, z: 0.12 });
      this.colliders.push(collider);
      this.pickups.push({ kind, mesh: item, collider, taken: false });
    }
  }

  // ---------------------------------------------------------------- colinas, parques, marcos

  park(castle: boolean, landmark: boolean): void {
    const { ox, oz, rand, level } = this;
    // relevo: malha 2 m + trimesh
    const seg = 24;
    const geo = new THREE.PlaneGeometry(CHUNK, CHUNK, seg, seg);
    geo.rotateX(-Math.PI / 2);
    geo.translate(ox + CHUNK / 2, 0, oz + CHUNK / 2);
    const pos = geo.getAttribute('position') as THREE.BufferAttribute;
    const uv = geo.getAttribute('uv') as THREE.BufferAttribute;
    const tile = this.lib.tile('mGrass');
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      pos.setY(i, level.heightAt(x, z));
      uv.setXY(i, x / tile, z / tile);
    }
    geo.computeVertexNormals();
    const verts = new Float32Array(pos.array as ArrayLike<number>);
    const index = geo.getIndex();
    const indices = new Uint32Array(index ? (index.array as ArrayLike<number>) : []);
    this.batch.add('mGrass', geo, 0, 0, 0);
    const { rapier, world } = this.physics;
    this.colliders.push(world.createCollider(rapier.ColliderDesc.trimesh(verts, indices).setFriction(0.9)));

    const free = (x: number, z: number, r: number) => {
      if (z < -40 && z > -480 && Math.abs(x - roadX(z)) < 6 + r) return false;
      if (Math.hypot(x - CASTLE.x, z - CASTLE.z) < 75 + r) return false;
      for (const [tx, tz] of this.trees) if (Math.hypot(tx - x, tz - z) < 3 + r) return false;
      return true;
    };
    if (landmark) this.playground(ox + 38, oz + 24);
    const count = castle ? 3 : landmark ? 4 : 6 + Math.floor(rand() * 7);
    for (let k = 0; k < count * 3 && this.trees.length < count; k++) {
      const x = ox + 3 + rand() * (CHUNK - 6);
      const z = oz + 3 + rand() * (CHUNK - 6);
      if (landmark && x > ox + 24) continue;
      if (free(x, z, 1.5)) this.tree(x, z, level.heightAt(x, z), 1 + rand() * 0.5);
    }
    // banco isolado e poste solitário no meio do nada
    if (rand() < 0.5) {
      const x = ox + 6 + rand() * 36;
      const z = oz + 6 + rand() * 36;
      if (free(x, z, 1)) {
        const y = level.heightAt(x, z);
        const r = rand() * Math.PI * 2;
        this.box('wood', 1.6, 0.08, 0.45, x, y + 0.45, z, true, r);
        this.box('wood', 1.6, 0.4, 0.06, x - Math.sin(r) * 0.22, y + 0.75, z - Math.cos(r) * 0.22, false, r);
        this.box('darkMetal', 1.5, 0.42, 0.06, x, y + 0.21, z, false, r);
      }
    }
    if (rand() < 0.45 && !castle) {
      const x = ox + 8 + rand() * 32;
      const z = oz + 8 + rand() * 32;
      if (free(x, z, 1)) this.lamp(x, z, level.heightAt(x, z));
    }
  }

  /** Parquinho abandonado (escorregador, balanços imóveis, gangorra, tanque de areia) e a torre d'água. */
  private playground(x: number, z: number): void {
    const y = 0;
    this.flat('mSand', { x0: x - 7, z0: z - 6, x1: x + 7, z1: z + 6 }, 0.01);
    // escorregador
    this.box('mToyBlue', 1.4, 0.1, 1.4, x - 4, y + 1.9, z - 2.5);
    for (const [dx, dz] of [
      [-0.65, -0.65],
      [0.65, -0.65],
      [-0.65, 0.65],
      [0.65, 0.65],
    ] as const)
      this.box('mToyYellow', 0.1, 1.9, 0.1, x - 4 + dx, y + 0.95, z - 2.5 + dz);
    this.box('mToyRed', 3.6, 0.08, 0.9, x - 4 + 2.4, y + 1.0, z - 2.5, false, 0);
    this.batch.add('mToyRed', boxGeometry(3.6, 0.08, 0.9, 1), x - 1.6, y + 1.0, z - 2.5, 0, 0, -0.5);
    for (let k = 0; k < 6; k++) this.box('mToyYellow', 0.9, 0.06, 0.06, x - 4, y + 0.3 + k * 0.3, z - 3.25, false);
    // balanços imóveis
    for (const dx of [-1.6, 1.6]) {
      this.batch.add('mToyRed', cylinderGeometry(0.07, 3.2, 1, 8), x + 3 + dx, y + 1.5, z + 2.5 - 0.9, 0, 0.3, 0);
      this.batch.add('mToyRed', cylinderGeometry(0.07, 3.2, 1, 8), x + 3 + dx, y + 1.5, z + 2.5 + 0.9, 0, -0.3, 0);
    }
    this.batch.add('mToyRed', cylinderGeometry(0.08, 3.6, 1, 8), x + 3, y + 3.0, z + 2.5, 0, 0, Math.PI / 2);
    for (const dx of [-0.7, 0.7]) {
      for (const s of [-0.22, 0.22]) this.box('darkMetal', 0.02, 2.4, 0.02, x + 3 + dx + s, y + 1.8, z + 2.5, false);
      this.box('mToyYellow', 0.55, 0.05, 0.25, x + 3 + dx, y + 0.6, z + 2.5, false);
    }
    this.colliders.push(this.physics.addStaticBox({ x: x + 3, y: 1.5, z: z + 2.5 }, { x: 1.8, y: 1.5, z: 0.15 }));
    // gangorra parada inclinada
    this.box('mToyYellow', 0.25, 0.5, 0.25, x - 3, y + 0.25, z + 3.5);
    this.batch.add('mToyBlue', boxGeometry(3.2, 0.08, 0.3, 1), x - 3, y + 0.5, z + 3.5, 0, 0, 0.28);

    // torre d'água branca (referência para se orientar)
    const tx = x - 2;
    const tz = z - 14;
    for (const [dx, dz] of [
      [-2.6, -2.6],
      [2.6, -2.6],
      [-2.6, 2.6],
      [2.6, 2.6],
    ] as const) {
      this.batch.add('mTowerWhite', cylinderGeometry(0.25, 16, 2, 8), tx + dx, 8, tz + dz);
      this.colliders.push(this.physics.addStaticBox({ x: tx + dx, y: 8, z: tz + dz }, { x: 0.3, y: 8, z: 0.3 }));
    }
    for (const yy of [5, 10]) {
      this.box('mTowerWhite', 5.4, 0.12, 0.12, tx, yy, tz - 2.6, false);
      this.box('mTowerWhite', 5.4, 0.12, 0.12, tx, yy, tz + 2.6, false);
      this.box('mTowerWhite', 0.12, 0.12, 5.4, tx - 2.6, yy, tz, false);
      this.box('mTowerWhite', 0.12, 0.12, 5.4, tx + 2.6, yy, tz, false);
    }
    this.batch.add('mTowerWhite', cylinderGeometry(4.2, 6, 3, 24), tx, 19, tz);
    this.batch.add('mTowerWhite', new THREE.ConeGeometry(4.5, 2.4, 24), tx, 23.2, tz);
    this.box('mTowerWhite', 0.25, 0.25, 0.25, tx, 24.5, tz, false);
    this.lamps.push({ pos: new THREE.Vector3(tx, 24.6, tz), brightness: 4 });
  }

  /** Trecho da estrada sinuosa que cruza este chunk (fora do bairro). */
  road(): void {
    const { ox, oz, level } = this;
    if (level.zoneOf(this.cx, this.cz) === 'SUBURB') return;
    const half = 3.6;
    const step = 2;
    const verts: number[] = [];
    const uvs: number[] = [];
    const idx: number[] = [];
    let along = 0;
    const zMin = Math.max(oz, -470);
    const zMax = Math.min(oz + CHUNK, -48);
    if (zMax <= zMin) return;
    let started = false;
    for (let z = zMax; z >= zMin - 0.001; z -= step) {
      const x = roadX(z);
      const xNext = roadX(z - 0.5);
      const tx = xNext - x;
      const tz = -0.5;
      const len = Math.hypot(tx, tz);
      const px = -tz / len;
      const pz = tx / len;
      const inside = x >= ox && x < ox + CHUNK;
      // cada faixa termina no primeiro ponto já fora do chunk: o chunk vizinho continua dali, sem buraco
      if (!inside && !started) continue;
      if (started) {
        const base = verts.length / 3 - 2;
        idx.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
      }
      for (const s of [-1, 1]) {
        const vx = x + px * half * s;
        const vz = z + pz * half * s;
        verts.push(vx, level.heightAt(vx, vz) + 0.06, vz);
        uvs.push((s + 1) * half / 3, along / 3);
      }
      along += step;
      started = inside;
      // poste na beira da estrada a cada ~40 m
      if (inside && Math.abs(z % 40) < step / 2 && z < -60) this.lamp(x + px * (half + 0.8), z + pz * (half + 0.8), level.heightAt(x + px * (half + 0.8), z + pz * (half + 0.8)));
    }
    if (idx.length === 0) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    // normais para cima (a estrada é quase plana; evita faces invertidas)
    const n = geo.getAttribute('normal') as THREE.BufferAttribute;
    for (let i = 0; i < n.count; i++) if (n.getY(i) < 0) n.setXYZ(i, -n.getX(i), -n.getY(i), -n.getZ(i));
    this.batch.add('mAsphalt', geo, 0, 0, 0);
  }

  // ---------------------------------------------------------------- passagens de chegada

  arrival(from: MotionEntry, register: (door: THREE.Object3D | null, colliders: RAPIER.Collider[]) => void): void {
    const colliders: RAPIER.Collider[] = [];
    const add = (c: RAPIER.Collider | null) => {
      if (c) colliders.push(c);
    };
    let door: THREE.Object3D | null = null;
    if (from === 1) {
      // porta de emergência branca de pé no meio da rua; do outro lado, o escuro do depósito
      const z = 32.6;
      add(this.box('mTrim', 0.12, 2.3, 0.18, 3.4, 1.15, z));
      add(this.box('mTrim', 0.12, 2.3, 0.18, 4.6, 1.15, z));
      this.box('mTrim', 1.32, 0.12, 0.18, 4, 2.36, z, false);
      this.batch.add('mDark', new THREE.PlaneGeometry(1.08, 2.25), 4, 1.12, z - 0.02);
      this.batch.add('mDark', new THREE.PlaneGeometry(1.08, 2.25).rotateY(Math.PI), 4, 1.12, z + 0.02);
      this.box('poolWhiteDoor', 0.05, 2.2, 1.05, 4.62 + 0.03, 1.1, z - 0.55, false);
    } else if (from === 2) {
      // bueiro aberto no meio da rua, a tampa largada ao lado
      const disc = new THREE.CircleGeometry(0.42, 20).rotateX(-Math.PI / 2);
      this.batch.add('mDark', disc, 4, 0.006, 28);
      this.batch.add('darkMetal', new THREE.CylinderGeometry(0.45, 0.45, 0.04, 20), 5.1, 0.03, 28.3);
      this.batch.add('darkMetal', new THREE.TorusGeometry(0.44, 0.04, 6, 20).rotateX(Math.PI / 2), 4, 0.02, 28);
    } else if (from === 0) {
      // fragmento de parede do Level 0 de pé na grama, com o desenho infantil no rasgo
      const x = 20;
      const z = -58.6;
      const y = this.level.heightAt(x, z);
      add(this.box('wallpaper:0', 3.2, 2.7, 0.16, x, y + 1.35, z));
      this.batch.add('mPainting', new THREE.PlaneGeometry(1.7, 1.9).rotateY(Math.PI), x, y + 1.25, z - 0.085);
      this.batch.add('mPainting', new THREE.PlaneGeometry(1.7, 1.9), x, y + 1.25, z + 0.085);
    } else if (from === '!') {
      // a porta verde de saída atrás do jogador, que se fecha e some
      const x = -26;
      const z = -125.6;
      const y = this.level.heightAt(x, z);
      const g = new THREE.Group();
      const frame = new THREE.Mesh(boxGeometry(1.5, 2.4, 0.2, 1), this.lib.get('darkMetal'));
      frame.position.y = 1.2;
      const leaf = new THREE.Mesh(boxGeometry(1.3, 2.2, 0.08, 1), this.lib.get('mGreenDoor'));
      leaf.position.set(0, 1.1, -0.12);
      const sign = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.28, 0.06), this.lib.get('exitGreen'));
      sign.position.set(0, 2.6, 0);
      sign.rotation.y = Math.PI;
      g.add(frame, leaf, sign);
      g.position.set(x, y, z);
      this.extra.push(g);
      add(this.physics.addStaticBox({ x, y: y + 1.2, z }, { x: 0.75, y: 1.2, z: 0.1 }));
      door = g;
    } else if (from === 37) {
      // a porta branca de madeira, seca, na parede da sala (por onde ele chegou)
      const dz = 14 + FRONT_ROOM - 0.03;
      this.box('poolWhiteDoor', 0.95, 2.1, 0.05, 16, FLOOR + 1.05, dz, false);
      for (const sx of [-0.53, 0.53]) this.box('mTrunk', 0.09, 2.2, 0.07, 16 + sx, FLOOR + 1.1, dz, false);
      this.box('mTrunk', 1.15, 0.09, 0.07, 16, FLOOR + 2.17, dz, false);
      this.box('darkMetal', 0.05, 0.05, 0.1, 16.34, FLOOR + 1.0, dz - 0.03, false);
    }
    // a porta que some é dona dos próprios colliders; o resto fica com o chunk
    if (!door) for (const c of colliders) if (!this.colliders.includes(c)) this.colliders.push(c);
    register(door, door ? colliders : []);
  }
}
