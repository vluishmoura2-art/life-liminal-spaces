import * as THREE from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Physics } from '@/physics/Physics';
import type { MaterialLibrary } from '@/world/materials';
import type { Fixture, LightSystem } from '@/world/LightSystem';
import { MeshBatch, boxGeometry, cylinderGeometry, flatGeometry } from '@/world/geometry';
import { hash3, mulberry32 } from '@/world/rng';
import { GOD_RAY, GUSH, SKYLIGHT, WATER_CLEAR, WATER_MURKY, WATER_Y } from './poolMaterials';

/** Lado de uma célula (m): 9 sub-células de 3 m, com as aberturas no centro de cada parede. */
export const CELL = 27;
const SUB = 3;
const NSUB = CELL / SUB;
const MID = CELL / 2;
/** Arco das passagens entre células: meia largura e altura onde começa a curva. */
const DOOR_HALF = 1.5;
const DOOR_SPRING = 2.4;
const WALL_T = 0.3;
/** Fundo das piscinas fundas. */
const PIT_FLOOR = -3.6;
/** Células carregadas quando a borda está a menos disso do jogador; descarregadas além de UNLOAD (m). */
const LOAD_DIST = 30;
const UNLOAD_DIST = 46;
/** Células esquecidas além disso (em células): voltar por outro caminho não leva ao mesmo lugar. */
const FORGET_CELLS = 3;

export type CellKind = 'HUB' | 'CORRIDOR' | 'POOL' | 'SLIDE';
const HEIGHT: Record<CellKind, number> = { HUB: 10, CORRIDOR: 4.4, POOL: 8, SLIDE: 11 };

/** De onde o jogador veio (decide a célula de chegada e o que fica atrás dele). */
export type PoolEntry = 0 | 1 | 2 | '!' | 'menu';

/** Túnel escuro no fundo de uma piscina: nadar para dentro leva a outro nível. */
export interface PoolExit {
  readonly min: THREE.Vector3;
  readonly max: THREE.Vector3;
  readonly to: 1 | 2;
  readonly center: THREE.Vector3;
}

/** Tobogã: dentro do retângulo e acima da água, o jogador escorrega na direção (dirX, dirZ). */
export interface Slide {
  readonly x0: number;
  readonly x1: number;
  readonly z0: number;
  readonly z1: number;
  readonly dirX: number;
  readonly dirZ: number;
}

/** Lugar onde o Watcher pode aparecer parado, observando. */
export interface WatchSpot {
  readonly pos: THREE.Vector3;
  /** Em pé na água (pode sumir mergulhando). */
  readonly water: boolean;
}

export interface CellInfo {
  readonly kind: CellKind;
  /** Água estagnada e turva (Hydrolitis Plague). */
  readonly murky: boolean;
}

interface Cell {
  readonly key: number;
  readonly cx: number;
  readonly cz: number;
  readonly info: CellInfo;
  readonly group: THREE.Group;
  readonly colliders: RAPIER.Collider[];
  readonly fixtures: Fixture[];
  readonly spots: WatchSpot[];
  readonly exits: PoolExit[];
  readonly slides: Slide[];
  readonly doors: RAPIER.Collider[];
  readonly glassDoors: RAPIER.Collider[];
}

interface LightSpec {
  readonly pos: THREE.Vector3;
  readonly matrix: THREE.Matrix4;
  readonly color: THREE.Color;
  readonly brightness: number;
  readonly dead: boolean;
}

const key = (cx: number, cz: number): number => (cx + 32768) * 65536 + (cz + 32768);
const SUN = new THREE.Color(1, 0.96, 0.88);
const COOL = new THREE.Color(0.82, 0.96, 1);
const SICK = new THREE.Color(0.78, 0.92, 0.66);
const UNIT_BOX = new THREE.BoxGeometry(1, 1, 1);
const tmpQ = new THREE.Quaternion();
const tmpE = new THREE.Euler();

/** Ruído de valor 2D (bilinear) para agrupar as zonas de água estagnada. */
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

/** Parede com passagem em arco: contorno em "U" invertido (sem furos), extrudado na espessura. */
function archGeometry(width: number, height: number, depth: number, half: number, spring: number, tile: number): THREE.BufferGeometry {
  const s = new THREE.Shape();
  s.moveTo(-width / 2, 0);
  s.lineTo(-half, 0);
  s.lineTo(-half, spring);
  s.absarc(0, spring, half, Math.PI, 0, true);
  s.lineTo(half, 0);
  s.lineTo(width / 2, 0);
  s.lineTo(width / 2, height);
  s.lineTo(-width / 2, height);
  s.lineTo(-width / 2, 0);
  const g = new THREE.ExtrudeGeometry(s, { depth, bevelEnabled: false, curveSegments: 14 });
  g.translate(0, 0, -depth / 2);
  g.clearGroups();
  const uv = g.getAttribute('uv') as THREE.BufferAttribute;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) / tile, uv.getY(i) / tile);
  // Indexada, como as caixas: o MeshBatch mescla tudo do mesmo material
  return mergeVertices(g);
}

/**
 * Level 37 — "Sublimity" / The Poolrooms.
 * Grade infinita de células de 27 m (salões de pilares inundados, corredores estreitos em arco,
 * piscinas fundas com escadas submersas, tobogãs). Cada célula é sorteada quando é vista e
 * esquecida quando o jogador se afasta: o caminho de volta raramente é o mesmo (não-euclidiano).
 */
export class PoolLevel {
  private readonly cells = new Map<number, Cell>();
  /** Sementes das células vistas recentemente (o "mapa" que o nível lembra). */
  private readonly seeds = new Map<number, number>();
  private readonly murkSalt = Math.floor(Math.random() * 1e6);
  readonly doorColliders = new Set<number>();
  /** Portas de vidro fosco no alto de escadarias de azulejo (saída para o Level 188). */
  readonly glassDoorColliders = new Set<number>();

  constructor(
    private readonly scene: THREE.Scene,
    private readonly physics: Physics,
    private readonly lights: LightSystem,
    private readonly lib: MaterialLibrary,
    private readonly entry: PoolEntry,
  ) {}

  /** Célula de chegada: salão de pilares (ou uma piscina funda, caindo do Level !). */
  get originKind(): CellKind {
    return this.entry === '!' ? 'POOL' : 'HUB';
  }

  /** Ponto de chegada (pés) e direção do olhar. */
  spawn(): { x: number; y: number; z: number; yaw: number } {
    if (this.entry === '!') return { x: 8.5, y: 4.2, z: 19.5, yaw: Math.PI };
    return { x: 4.5, y: 0, z: 24.2, yaw: 0 };
  }

  /** Câmera de segurança do menu: alto, num canto do salão, cruzando a floresta de pilares. */
  feedSpot(): { x: number; z: number; h: number; yaw: number; pitch: number } {
    return { x: 1.1, z: 25.9, h: 8.4, yaw: -Math.PI / 4, pitch: -0.36 };
  }

  info(x: number, z: number): CellInfo | null {
    return this.cells.get(key(Math.floor(x / CELL), Math.floor(z / CELL)))?.info ?? null;
  }

  /** Carrega as células próximas (no máximo `budget` por chamada) e descarrega/esquece as distantes. */
  update(pos: THREE.Vector3, budget = 1): void {
    const pcx = Math.floor(pos.x / CELL);
    const pcz = Math.floor(pos.z / CELL);
    const wanted: [number, number, number][] = [];
    for (let dz = -2; dz <= 2; dz++) {
      for (let dx = -2; dx <= 2; dx++) {
        const cx = pcx + dx;
        const cz = pcz + dz;
        if (this.cells.has(key(cx, cz))) continue;
        const d = this.distToCell(pos, cx, cz);
        if (d < LOAD_DIST) wanted.push([cx, cz, d]);
      }
    }
    wanted.sort((a, b) => a[2] - b[2]);
    let built = 0;
    for (const [cx, cz, d] of wanted) {
      // a célula sob/colada no jogador é gerada na hora, sempre
      if (built >= budget && d > 2) break;
      this.build(cx, cz);
      built++;
    }
    for (const c of [...this.cells.values()]) if (this.distToCell(pos, c.cx, c.cz) > UNLOAD_DIST) this.unload(c);
    for (const k of [...this.seeds.keys()]) {
      if (this.cells.has(k)) continue;
      const cx = Math.floor(k / 65536) - 32768;
      const cz = (k % 65536) - 32768;
      if (Math.max(Math.abs(cx - pcx), Math.abs(cz - pcz)) > FORGET_CELLS) this.seeds.delete(k);
    }
  }

  *spots(): Generator<WatchSpot> {
    for (const c of this.cells.values()) yield* c.spots;
  }

  *exits(): Generator<PoolExit> {
    for (const c of this.cells.values()) yield* c.exits;
  }

  *slides(): Generator<Slide> {
    for (const c of this.cells.values()) yield* c.slides;
  }

  dispose(): void {
    for (const c of [...this.cells.values()]) this.unload(c);
    this.seeds.clear();
  }

  private distToCell(pos: THREE.Vector3, cx: number, cz: number): number {
    const x0 = cx * CELL;
    const z0 = cz * CELL;
    const dx = Math.max(x0 - pos.x, 0, pos.x - (x0 + CELL));
    const dz = Math.max(z0 - pos.z, 0, pos.z - (z0 + CELL));
    return Math.hypot(dx, dz);
  }

  private build(cx: number, cz: number): void {
    const k = key(cx, cz);
    let seed = this.seeds.get(k);
    if (seed === undefined) {
      seed = Math.floor(Math.random() * 2 ** 31);
      this.seeds.set(k, seed);
    }
    const rand = mulberry32(seed);
    let kind: CellKind;
    if (cx === 0 && cz === 0) kind = this.originKind;
    else {
      const r = rand();
      kind = r < 0.34 ? 'HUB' : r < 0.64 ? 'CORRIDOR' : r < 0.86 ? 'POOL' : 'SLIDE';
    }
    const far = Math.max(Math.abs(cx), Math.abs(cz)) >= 2;
    const murky = far && valueNoise(cx / 3.2, cz / 3.2, this.murkSalt) > 0.66;
    const b = new CellBuilder(this.physics, this.lib, cx, cz, { kind, murky }, rand);
    b.build(cx === 0 && cz === 0 ? this.entry : null);

    const group = b.batch.build((m) => this.lib.get(m));
    group.add(b.transparent.build((m) => TRANSPARENT[m] ?? WATER_CLEAR, false));
    for (const o of b.extra) group.add(o);
    const fixtures = b.makeFixtures(group);
    group.name = `pool ${cx},${cz} ${kind}${murky ? ' murky' : ''}`;
    this.scene.add(group);
    for (const f of fixtures) this.lights.add(f);
    for (const d of b.doors) this.doorColliders.add(d.handle);
    for (const d of b.glassDoors) this.glassDoorColliders.add(d.handle);
    this.cells.set(k, { key: k, cx, cz, info: { kind, murky }, group, colliders: b.colliders, fixtures, spots: b.spots, exits: b.exits, slides: b.slides, doors: b.doors, glassDoors: b.glassDoors });
  }

  private unload(c: Cell): void {
    this.scene.remove(c.group);
    c.group.traverse((o) => {
      if (o instanceof THREE.Mesh && o.geometry !== UNIT_BOX) o.geometry.dispose();
    });
    this.physics.removeColliders(c.colliders);
    this.lights.remove(c.fixtures);
    for (const d of c.doors) this.doorColliders.delete(d.handle);
    for (const d of c.glassDoors) this.glassDoorColliders.delete(d.handle);
    this.cells.delete(c.key);
  }
}

const TRANSPARENT: Record<string, THREE.Material> = { water: WATER_CLEAR, waterMurky: WATER_MURKY, godray: GOD_RAY, gush: GUSH };

/** Monta uma célula: geometria mesclada por material, colliders, luzes, pontos do Watcher e saídas. */
class CellBuilder {
  readonly batch = new MeshBatch();
  readonly transparent = new MeshBatch();
  readonly colliders: RAPIER.Collider[] = [];
  readonly extra: THREE.Object3D[] = [];
  readonly spots: WatchSpot[] = [];
  readonly exits: PoolExit[] = [];
  readonly slides: Slide[] = [];
  readonly doors: RAPIER.Collider[] = [];
  readonly glassDoors: RAPIER.Collider[] = [];
  private readonly lightSpecs: LightSpec[] = [];
  private readonly ox: number;
  private readonly oz: number;
  private readonly h: number;
  private readonly white: string;
  private readonly blue: string;
  private readonly deep: string;

  constructor(
    private readonly physics: Physics,
    private readonly lib: MaterialLibrary,
    private readonly cx: number,
    private readonly cz: number,
    private readonly info: CellInfo,
    private readonly rand: () => number,
  ) {
    this.ox = cx * CELL;
    this.oz = cz * CELL;
    this.h = HEIGHT[info.kind];
    this.white = info.murky ? 'poolTileMurky' : 'poolTile';
    this.blue = info.murky ? 'poolTileMurky' : 'poolTileBlue';
    this.deep = info.murky ? 'poolTileMurky' : 'poolTileDeep';
  }

  build(arrival: PoolEntry | null): void {
    const { info } = this;
    this.shell();
    switch (info.kind) {
      case 'HUB':
        this.hub();
        break;
      case 'CORRIDOR':
        this.corridors();
        break;
      case 'POOL':
        this.pool();
        break;
      case 'SLIDE':
        this.slide();
        break;
    }
    if (arrival !== null) this.arrival(arrival);
    // escadaria de azulejos brancos subindo da água até uma porta de vidro fosco (Level 188)
    if (info.kind === 'HUB' && ((this.cx === 0 && this.cz === 0) || this.rand() < 0.22)) this.frostedStairs();
    // Água em toda a célula (onde há parede/pilar ela fica escondida dentro)
    this.transparent.add(info.murky ? 'waterMurky' : 'water', flatGeometry(CELL, CELL, 1, true), this.ox + MID, WATER_Y, this.oz + MID);
  }

  // ---------------------------------------------------------------- helpers (coordenadas locais 0..27)

  private box(k: string, w: number, h: number, d: number, lx: number, y: number, lz: number, rotY = 0, collide = true): void {
    const x = this.ox + lx;
    const z = this.oz + lz;
    this.batch.add(k, boxGeometry(w, h, d, this.lib.tile(k)), x, y, z, rotY);
    if (collide) this.colliders.push(this.physics.addStaticBox({ x, y, z }, { x: w / 2, y: h / 2, z: d / 2 }, rotY));
  }

  /** Caixa sólida entre dois cantos (local) e duas alturas. */
  private block(k: string, x0: number, z0: number, x1: number, z1: number, y0: number, y1: number, collide = true): void {
    this.box(k, x1 - x0, y1 - y0, z1 - z0, (x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2, 0, collide);
  }

  private collider(lx: number, y: number, lz: number, hx: number, hy: number, hz: number): void {
    this.colliders.push(this.physics.addStaticBox({ x: this.ox + lx, y, z: this.oz + lz }, { x: hx, y: hy, z: hz }));
  }

  /** Caixa inclinada no eixo Z (tobogã), com collider girado de verdade. */
  private tilted(k: string, w: number, h: number, d: number, lx: number, y: number, lz: number, rotZ: number): void {
    const x = this.ox + lx;
    const z = this.oz + lz;
    this.batch.add(k, boxGeometry(w, h, d, this.lib.tile(k)), x, y, z, 0, 0, rotZ);
    const { rapier, world } = this.physics;
    tmpQ.setFromEuler(tmpE.set(0, 0, rotZ));
    const desc = rapier.ColliderDesc.cuboid(w / 2, h / 2, d / 2)
      .setTranslation(x, y, z)
      .setRotation({ x: tmpQ.x, y: tmpQ.y, z: tmpQ.z, w: tmpQ.w })
      .setFriction(0.2);
    this.colliders.push(world.createCollider(desc));
  }

  private flat(k: string, x0: number, z0: number, x1: number, z1: number, y: number, up: boolean): void {
    this.batch.add(k, flatGeometry(x1 - x0, z1 - z0, this.lib.tile(k), up), this.ox + (x0 + x1) / 2, y, this.oz + (z0 + z1) / 2);
  }

  /** Luz no teto: painel emissivo (instância) + uma das luzes reais do pool quando estiver perto. */
  private light(lx: number, y: number, lz: number, sx: number, sy: number, sz: number, color: THREE.Color, brightness: number, visible = true): void {
    const murky = this.info.murky;
    const pos = new THREE.Vector3(this.ox + lx, y, this.oz + lz);
    const matrix = new THREE.Matrix4().compose(pos, new THREE.Quaternion(), visible ? new THREE.Vector3(sx, sy, sz) : new THREE.Vector3(0, 0, 0));
    this.lightSpecs.push({
      pos,
      matrix,
      color: murky ? SICK : color,
      brightness: brightness * (murky ? 0.4 : 1),
      dead: murky && this.rand() < 0.3,
    });
  }

  /** Claraboia alta e inalcançável com o volume de luz do sol descendo inclinado. */
  private skylight(lx: number, lz: number, size: number): void {
    const h = this.h;
    this.light(lx, h - 0.03, lz, size, 0.05, size, SUN, 70 + h * 3);
    // moldura funda no teto
    for (const s of [-1, 1]) {
      this.box(this.white, size + 0.5, 0.5, 0.25, lx, h - 0.25, lz + s * (size / 2 + 0.12), 0, false);
      this.box(this.white, 0.25, 0.5, size, lx + s * (size / 2 + 0.12), h - 0.25, lz, 0, false);
    }
    if (this.info.murky) return;
    const len = h - WATER_Y + 0.4;
    const geo = new THREE.CylinderGeometry(size * 0.72, size * 1.05, len, 4, 1, true);
    geo.rotateY(Math.PI / 4);
    geo.translate(0, -len / 2, 0);
    this.transparent.add('godray', geo, this.ox + lx, h - 0.05, this.oz + lz, 0, 0.16, -0.1);
  }

  /** Fixtures (painéis instanciados) da célula. */
  makeFixtures(group: THREE.Group): Fixture[] {
    const n = this.lightSpecs.length;
    if (!n) return [];
    const mesh = new THREE.InstancedMesh(UNIT_BOX, SKYLIGHT, n);
    mesh.frustumCulled = false;
    const fixtures: Fixture[] = [];
    this.lightSpecs.forEach((l, i) => {
      mesh.setMatrixAt(i, l.matrix);
      mesh.setColorAt(i, l.color);
      fixtures.push({
        pos: l.pos,
        color: l.color,
        brightness: l.brightness,
        broken: false,
        dead: l.dead,
        phase: hash3(this.cx, this.cz, i) * 100,
        mesh,
        index: i,
        power: 1,
        written: -1,
      });
    });
    mesh.instanceMatrix.needsUpdate = true;
    group.add(mesh);
    return fixtures;
  }

  private spot(lx: number, y: number, lz: number): void {
    this.spots.push({ pos: new THREE.Vector3(this.ox + lx, y, this.oz + lz), water: y < WATER_Y });
  }

  // ---------------------------------------------------------------- casca: piso, teto, paredes com arcos

  private shell(): void {
    const { h, white, blue } = this;
    const pool = this.info.kind === 'POOL';
    if (!pool) {
      this.flat(white, 0, 0, CELL, CELL, 0, true);
      this.collider(MID, -0.5, MID, MID, 0.5, MID);
    }
    this.flat(white, 0, 0, CELL, CELL, h, false);
    const arch = (lx: number, lz: number, rotY: number) =>
      this.batch.add(white, archGeometry(CELL, h, WALL_T, DOOR_HALF, DOOR_SPRING, this.lib.tile(white)), this.ox + lx, 0, this.oz + lz, rotY);
    arch(MID, WALL_T / 2, 0);
    arch(MID, CELL - WALL_T / 2, 0);
    arch(WALL_T / 2, MID, Math.PI / 2);
    arch(CELL - WALL_T / 2, MID, Math.PI / 2);
    // nas passagens: o fim de uma linha de visão longa atravessando vários arcos
    for (const [x, z] of [
      [MID, 1.4],
      [MID, CELL - 1.4],
      [1.4, MID],
      [CELL - 1.4, MID],
    ] as const)
      this.spot(x, 0, z);
    const side = (MID - DOOR_HALF) / 2;
    const lintel = DOOR_SPRING + DOOR_HALF * 0.75;
    for (const [alongX, c] of [
      [true, WALL_T / 2],
      [true, CELL - WALL_T / 2],
      [false, WALL_T / 2],
      [false, CELL - WALL_T / 2],
    ] as const) {
      for (const s of [side, CELL - side]) {
        if (alongX) this.collider(s, h / 2, c, side, h / 2, WALL_T / 2);
        else this.collider(c, h / 2, s, WALL_T / 2, h / 2, side);
      }
      if (alongX) this.collider(MID, (lintel + h) / 2, c, DOOR_HALF, (h - lintel) / 2, WALL_T / 2);
      else this.collider(c, (lintel + h) / 2, MID, WALL_T / 2, (h - lintel) / 2, DOOR_HALF);
      // faixa de azulejo azul na base da parede, dos dois lados da passagem
      if (this.info.kind !== 'CORRIDOR') {
        const inner = c < MID ? c + WALL_T / 2 + 0.01 : c - WALL_T / 2 - 0.01;
        for (const s of [side + WALL_T / 2, CELL - side - WALL_T / 2]) {
          const len = side * 2 - WALL_T;
          if (alongX) this.box(blue, len, 1.2, 0.02, s, 0.6, inner, 0, false);
          else this.box(blue, 0.02, 1.2, len, inner, 0.6, s, 0, false);
        }
      }
    }
  }

  // ---------------------------------------------------------------- salão de pilares inundado

  private hub(): void {
    const { rand, h, white, blue } = this;
    const square = rand() < 0.55;
    for (let i = 0; i < 6; i++) {
      for (let j = 0; j < 6; j++) {
        if (rand() < 0.1) continue;
        const x = 2.25 + i * 4.5;
        const z = 2.25 + j * 4.5;
        if (square) {
          this.box(white, 1.2, h, 1.2, x, h / 2, z);
          this.box(blue, 1.28, 1.1, 1.28, x, 0.55, z, 0, false);
          this.box(white, 1.7, 0.4, 1.7, x, h - 0.5, z, 0, false);
        } else {
          this.batch.add(white, cylinderGeometry(0.66, h, this.lib.tile(white), 18), this.ox + x, h / 2, this.oz + z);
          this.batch.add(blue, cylinderGeometry(0.7, 1.1, this.lib.tile(blue), 18), this.ox + x, 0.55, this.oz + z);
          this.collider(x, h / 2, z, 0.55, h / 2, 0.55);
        }
      }
    }
    // faixas de raia no piso
    const alongX = rand() < 0.5;
    for (const p of [4.5, 9, 18, 22.5]) {
      if (alongX) this.box(blue, CELL - 0.8, 0.012, 0.28, MID, 0.006, p, 0, false);
      else this.box(blue, 0.28, 0.012, CELL - 0.8, p, 0.006, MID, 0, false);
    }
    // claraboias entre os pilares
    const slots = [4.5, 9, 13.5, 18, 22.5];
    const count = 2 + Math.floor(rand() * 3);
    for (let k = 0; k < count; k++) this.skylight(slots[Math.floor(rand() * 5)] ?? MID, slots[Math.floor(rand() * 5)] ?? MID, 2.2);
    // mezanino inalcançável (o Watcher observa dali)
    if (rand() < 0.45) {
      const side = Math.floor(rand() * 4);
      const d = 3.4;
      const y = 4.3;
      if (side === 0 || side === 1) {
        const z = side === 0 ? WALL_T + d / 2 : CELL - WALL_T - d / 2;
        const edge = side === 0 ? WALL_T + d : CELL - WALL_T - d;
        this.box(white, CELL - 0.6, 0.3, d, MID, y - 0.15, z);
        this.box(white, CELL - 0.6, 0.9, 0.2, MID, y + 0.45, edge, 0, false);
        for (const x of [5, 11, 16, 22]) this.spot(x, y, side === 0 ? WALL_T + 1.4 : CELL - WALL_T - 1.4);
      } else {
        const x = side === 2 ? WALL_T + d / 2 : CELL - WALL_T - d / 2;
        const edge = side === 2 ? WALL_T + d : CELL - WALL_T - d;
        this.box(white, d, 0.3, CELL - 0.6, x, y - 0.15, MID);
        this.box(white, 0.2, 0.9, CELL - 0.6, edge, y + 0.45, MID, 0, false);
        for (const z of [5, 11, 16, 22]) this.spot(side === 2 ? WALL_T + 1.4 : CELL - WALL_T - 1.4, y, z);
      }
    } else if (rand() < 0.4) {
      // escada que sobe e termina numa parede lisa
      for (let k = 0; k < 10; k++) {
        const top = 0.32 * (k + 1);
        this.block(white, 17 + k * 0.8, 25.4, 17.8 + k * 0.8, CELL - WALL_T, 0, top);
      }
    }
    for (let k = 0; k < 10; k++) this.spot(slots[Math.floor(rand() * 5)] ?? MID, 0, slots[Math.floor(rand() * 5)] ?? MID);
  }

  // ---------------------------------------------------------------- corredores estreitos em arco

  private corridors(): void {
    const { rand, h, white } = this;
    const open = new Array<boolean>(NSUB * NSUB).fill(false);
    const at = (i: number, j: number) => i >= 0 && j >= 0 && i < NSUB && j < NSUB && (open[j * NSUB + i] ?? false);
    const carve = (i: number, j: number) => {
      open[j * NSUB + i] = true;
    };
    const line = (a: [number, number], b: [number, number]) => {
      let [i, j] = a;
      carve(i, j);
      while (i !== b[0] || j !== b[1]) {
        if (i !== b[0]) i += Math.sign(b[0] - i);
        else j += Math.sign(b[1] - j);
        carve(i, j);
      }
    };
    const c = (NSUB - 1) / 2;
    // De cada abertura até o centro, com desvios em 90° que cortam a linha de visão
    for (let side = 0; side < 4; side++) {
      const a = 1 + Math.floor(rand() * 2);
      const b = a + 1 + Math.floor(rand() * (c - a));
      const o = 1 + Math.floor(rand() * (NSUB - 2));
      // em coordenadas (u ao longo da entrada, v lateral), depois giradas para o lado certo
      const pts: [number, number][] = [
        [0, c],
        [a, c],
        [a, o],
        [b, o],
        [b, c],
        [c, c],
      ];
      const map = ([u, v]: [number, number]): [number, number] =>
        side === 0 ? [v, u] : side === 1 ? [v, NSUB - 1 - u] : side === 2 ? [u, v] : [NSUB - 1 - u, v];
      for (let k = 1; k < pts.length; k++) {
        const p = pts[k - 1];
        const q = pts[k];
        if (p && q) line(map(p), map(q));
      }
    }
    // becos sem saída
    for (let k = 0; k < 3; k++) {
      const i = 1 + Math.floor(rand() * (NSUB - 2));
      const j = 1 + Math.floor(rand() * (NSUB - 2));
      if (!at(i, j)) continue;
      const dir = Math.floor(rand() * 4);
      const len = 2 + Math.floor(rand() * 3);
      const di = dir === 0 ? 1 : dir === 1 ? -1 : 0;
      const dj = dir === 2 ? 1 : dir === 3 ? -1 : 0;
      line([i, j], [Math.max(1, Math.min(NSUB - 2, i + di * len)), Math.max(1, Math.min(NSUB - 2, j + dj * len))]);
    }

    // Blocos sólidos (fileiras mescladas)
    for (let j = 0; j < NSUB; j++) {
      let i = 0;
      while (i < NSUB) {
        if (at(i, j)) {
          i++;
          continue;
        }
        let e = i;
        while (e + 1 < NSUB && !at(e + 1, j)) e++;
        this.block(white, i * SUB, j * SUB, (e + 1) * SUB, (j + 1) * SUB, 0, h);
        i = e + 1;
      }
    }

    // Arcos nas passagens retas, luz indireta vinda das curvas e frestas de luz no teto
    const archGeo = () => archGeometry(SUB, h, 0.4, 1.3, 2.5, this.lib.tile(white));
    for (let j = 0; j < NSUB; j++) {
      for (let i = 0; i < NSUB; i++) {
        if (!at(i, j)) continue;
        const x = i * SUB + SUB / 2;
        const z = j * SUB + SUB / 2;
        const ns = at(i, j - 1) || at(i, j + 1);
        const ew = at(i - 1, j) || at(i + 1, j);
        if (at(i + 1, j) && !at(i, j - 1) && !at(i, j + 1) && !at(i + 1, j - 1) && !at(i + 1, j + 1) && rand() < 0.55)
          this.batch.add(white, archGeo(), this.ox + (i + 1) * SUB, 0, this.oz + z, Math.PI / 2);
        if (at(i, j + 1) && !at(i - 1, j) && !at(i + 1, j) && !at(i - 1, j + 1) && !at(i + 1, j + 1) && rand() < 0.55)
          this.batch.add(white, archGeo(), this.ox + x, 0, this.oz + (j + 1) * SUB, 0);
        if (ns && ew) {
          // curva/cruzamento: luz escondida (só o brilho rebatendo nos azulejos)
          if (rand() < 0.55) this.light(x, h - 0.35, z, 0, 0, 0, COOL, 9, false);
        } else if (rand() < 0.12) {
          this.light(x, h - 0.02, z, ns ? 0.35 : 1.6, 0.04, ns ? 1.6 : 0.35, COOL, 6);
        }
        const edge = Math.min(i, j, NSUB - 1 - i, NSUB - 1 - j);
        if (edge <= 2 && rand() < 0.5) this.spot(x, 0, z);
      }
    }
    // sempre ao menos uma luz no centro
    this.light(c * SUB + SUB / 2, h - 0.35, c * SUB + SUB / 2, 0, 0, 0, COOL, 8, false);
  }

  // ---------------------------------------------------------------- piscina funda

  private pool(): void {
    const { rand, h, white, blue, deep } = this;
    const P0 = 3;
    const P1 = CELL - 3;
    // passarela de borda (3 m) com a água na canela
    for (const [x0, z0, x1, z1] of [
      [0, 0, CELL, P0],
      [0, P1, CELL, CELL],
      [0, P0, P0, P1],
      [P1, P0, CELL, P1],
    ] as const) {
      this.flat(white, x0, z0, x1, z1, 0, true);
      this.block(deep, x0, z0, x1, z1, PIT_FLOOR - 0.6, -0.02, true);
    }
    // fundo, paredes do fosso e borda
    this.flat(deep, P0, P0, P1, P1, PIT_FLOOR, true);
    this.collider(MID, PIT_FLOOR - 0.5, MID, MID, 0.5, MID);
    for (const x of [6, 9, 18, 21]) this.box(white, 0.25, 0.01, P1 - P0 - 3, x, PIT_FLOOR + 0.005, MID, 0, false);
    for (const s of [P0, P1]) {
      this.box(white, P1 - P0 + 0.4, 0.07, 0.4, MID, 0.035, s, 0, false);
      this.box(white, 0.4, 0.07, P1 - P0 + 0.4, s, 0.035, MID, 0, false);
    }

    // escadaria submersa descendo da borda norte até o fundo
    for (let k = 0; k < 12; k++) this.block(white, P0 + k * 0.5, P0, P0 + (k + 1) * 0.5, P0 + 2.4, PIT_FLOOR, -0.3 * (k + 1));

    // passarelas estreitas sem guarda-corpo (submersas: dá para ver o fundo de cada lado)
    const crossX = rand() < 0.6;
    const crossZ = !crossX || rand() < 0.35;
    const catwalk = (alongX: boolean) => {
      if (alongX) this.block(white, P0, MID - 0.6, P1, MID + 0.6, -0.3, 0);
      else this.block(white, MID - 0.6, P0, MID + 0.6, P1, -0.3, 0);
      for (let t = P0 + 3; t < P1; t += 4.5) {
        if (alongX) this.block(white, t - 0.25, MID - 0.25, t + 0.25, MID + 0.25, PIT_FLOOR, -0.3, false);
        else this.block(white, MID - 0.25, t - 0.25, MID + 0.25, t + 0.25, PIT_FLOOR, -0.3, false);
      }
    };
    if (crossX) catwalk(true);
    if (crossZ) catwalk(false);

    // plataforma isolada com escada que sai da água (e às vezes a porta branca)
    if (rand() < 0.7) {
      const top = 1.4;
      this.block(white, 17.8, 17.8, 21.2, 21.2, PIT_FLOOR, top);
      this.box(blue, 3.42, 1.0, 3.42, 19.5, top - 0.5, 19.5, 0, false);
      for (let k = 0; k < 6; k++) this.block(white, 17.8 - (k + 1) * 0.5, 18.6, 17.8 - k * 0.5, 20.4, PIT_FLOOR, top - 0.3 * (k + 1));
      if (rand() < 0.22) this.whiteDoor(19.5, top, 21.0, Math.PI, true);
      else this.spot(19.5, top, 19.5);
    }

    // túnel escuro no fundo: leva de volta ao Level 1 ou ao Level 2
    if (rand() < 0.55) {
      const zc = 18.5;
      const y0 = PIT_FLOOR;
      const th = 2.2;
      this.batch.add('poolVoid', new THREE.PlaneGeometry(2.6, th).rotateY(Math.PI / 2), this.ox + P0 + 0.015, y0 + th / 2, this.oz + zc);
      this.box(white, 0.2, 0.3, 3.2, P0 + 0.1, y0 + th + 0.15, zc, 0, false);
      for (const s of [-1, 1]) this.box(white, 0.2, th, 0.3, P0 + 0.1, y0 + th / 2, zc + s * 1.45, 0, false);
      const to: 1 | 2 = rand() < 0.5 ? 1 : 2;
      this.exits.push({
        min: new THREE.Vector3(this.ox + P0 - 1, y0 - 2, this.oz + zc - 1.3),
        max: new THREE.Vector3(this.ox + P0 + 0.62, y0 + th - 0.3, this.oz + zc + 1.3),
        to,
        center: new THREE.Vector3(this.ox + P0, y0 + th / 2, this.oz + zc),
      });
    }

    const count = 2 + Math.floor(rand() * 2);
    for (let k = 0; k < count; k++) this.skylight(6 + rand() * 15, 6 + rand() * 15, 2.4);
    this.light(MID, h - 0.4, 1.5, 0, 0, 0, COOL, 10, false);
    for (const [x, z] of [
      [1.5, 1.5],
      [25.5, 1.5],
      [1.5, 25.5],
      [25.5, 25.5],
      [MID, 25.5],
    ] as const)
      this.spot(x, 0, z);
  }

  // ---------------------------------------------------------------- tobogã e andar superior seco

  private slide(): void {
    const { rand, white, blue } = this;
    const top = 4.5;
    // andar superior seco no canto noroeste (sem guarda-corpo)
    this.block(white, WALL_T, WALL_T, 10.5, 4.8, 0, top);
    this.box(blue, 10.5 - WALL_T, 1.0, 0.02, (10.5 + WALL_T) / 2, 0.5, 4.81, 0, false);
    // escada subindo da água
    for (let k = 0; k < 14; k++) this.block(white, WALL_T, 4.8 + k * 0.45, 2.6, 4.8 + (k + 1) * 0.45, 0, top - 0.3 * (k + 1));

    // tobogã largo descendo para a água, para leste
    const x0 = 10.5;
    const x1 = 23.2;
    const yBottom = 0.25;
    const run = x1 - x0;
    const drop = top - yBottom;
    const a = Math.atan2(drop, run);
    const len = Math.hypot(run, drop);
    const zc = 2.4;
    const th = 0.2;
    const cx = (x0 + x1) / 2;
    const cy = (top + yBottom) / 2 - (th / 2) * Math.cos(a);
    this.tilted(blue, len, th, 2.4, cx, cy, zc, -a);
    for (const s of [-1, 1]) this.tilted(white, len, 0.5, 0.15, cx, cy + 0.25, zc + s * 1.27, -a);
    for (const x of [19, 22]) {
      const yAt = top - (x - x0) * Math.tan(a) - 0.25;
      this.block(white, x - 0.3, zc - 0.3, x + 0.3, zc + 0.3, 0, yAt);
    }
    this.slides.push({ x0: this.ox + x0, x1: this.ox + x1, z0: this.oz + zc - 1.2, z1: this.oz + zc + 1.2, dirX: 1, dirZ: 0 });

    // pilares redondos no quadrante sudeste
    for (const [x, z] of [
      [18, 18],
      [22.5, 18],
      [18, 22.5],
      [22.5, 22.5],
      [6.75, 20.25],
    ] as const) {
      this.batch.add(white, cylinderGeometry(0.66, this.h, this.lib.tile(white), 18), this.ox + x, this.h / 2, this.oz + z);
      this.collider(x, this.h / 2, z, 0.55, this.h / 2, 0.55);
    }

    if (rand() < 0.45) this.whiteDoor(6, top, WALL_T + 0.04, 0, false);
    else this.spot(6, top, 2.5);
    this.skylight(17, 9, 2.6);
    this.skylight(8, 17, 2.6);
    if (rand() < 0.5) this.skylight(21, 21, 2.2);
    this.spot(22.5, 0, 13.5);
    this.spot(4.5, 0, 22.5);
    this.spot(24.5, 0, 24.5);
  }

  /** A porta branca de madeira, seca, numa plataforma alta (saída para níveis seguros). */
  private whiteDoor(lx: number, y: number, lz: number, rotY: number, freestanding: boolean): void {
    const fz = Math.cos(rotY);
    this.box('poolWhiteDoor', 0.95, 2.1, 0.06, lx, y + 1.05, lz, rotY, false);
    for (const s of [-0.53, 0.53]) this.box(this.white, 0.1, 2.2, freestanding ? 0.16 : 0.1, lx + s * fz, y + 1.1, lz, rotY, freestanding);
    this.box(this.white, 1.16, 0.1, freestanding ? 0.16 : 0.1, lx, y + 2.2, lz, rotY, false);
    this.box('darkMetal', 0.04, 0.04, 0.12, lx + 0.36 * fz, y + 1.0, lz, rotY, false);
    const d = this.physics.addStaticBox({ x: this.ox + lx, y: y + 1.05, z: this.oz + lz }, { x: 0.48, y: 1.05, z: 0.05 }, rotY);
    this.colliders.push(d);
    this.doors.push(d);
    this.light(lx, y + 3.2, lz + 1.2 * fz, 0, 0, 0, SUN, 4, false);
  }

  /** Escadaria de azulejos brancos encostada na parede norte, no corredor livre entre os pilares, e a porta de vidro fosco. */
  private frostedStairs(): void {
    const x = 4.5;
    const top = 1.8;
    const w = 0.75;
    for (let k = 0; k < 6; k++) this.block(this.white, x - w, 5.5 - (k + 1) * 0.5, x + w, 5.5 - k * 0.5, 0, 0.3 * (k + 1));
    this.block(this.white, x - w, WALL_T, x + w, 2.5, 0, top);
    for (const s of [-1, 1]) this.block(this.blue, x + s * (w + 0.04) - 0.04, WALL_T, x + s * (w + 0.04) + 0.04, 5.5, 0, 0.15, false);
    // porta de vidro fosco com moldura de azulejo, luz fria atrás e a placa verde de saída
    const z = WALL_T + 0.04;
    this.box('cFrosted', 1.0, 2.1, 0.06, x, top + 1.05, z, 0, false);
    for (const s of [-0.56, 0.56]) this.box(this.white, 0.12, 2.25, 0.12, x + s, top + 1.12, z, 0, false);
    this.box(this.white, 1.24, 0.12, 0.12, x, top + 2.2, z, 0, false);
    this.box('darkMetal', 0.04, 0.3, 0.05, x + 0.36, top + 1.0, z + 0.05, 0, false);
    this.box('exitGreen', 0.55, 0.2, 0.04, x, top + 2.45, z + 0.02, 0, false);
    const d = this.physics.addStaticBox({ x: this.ox + x, y: top + 1.05, z: this.oz + z }, { x: 0.5, y: 1.05, z: 0.06 });
    this.colliders.push(d);
    this.glassDoors.push(d);
    this.light(x, top + 2.9, 1.4, 0, 0, 0, COOL, 4, false);
  }

  /** O que fica atrás do jogador na chegada: a passagem de onde ele veio. */
  private arrival(from: PoolEntry): void {
    const x = 4.5;
    const wall = CELL - WALL_T;
    if (from === 0) {
      // porta de metal úmida; o carpete encharcado vira azulejo
      this.box('paintedMetal', 1.0, 2.1, 0.06, x, 1.05, wall - 0.03, 0, false);
      for (const s of [-0.55, 0.55]) this.box('darkMetal', 0.08, 2.2, 0.1, x + s, 1.1, wall - 0.05, 0, false);
      this.box('darkMetal', 1.18, 0.08, 0.1, x, 2.18, wall - 0.05);
      this.batch.add('carpet:4', flatGeometry(1.3, 1.6, this.lib.tile('carpet'), true), this.ox + x, 0.012, this.oz + wall - 0.85);
      this.batch.add('carpet:4', flatGeometry(0.9, 0.9, this.lib.tile('carpet'), true), this.ox + x + 0.1, 0.01, this.oz + wall - 2.0);
    } else if (from === 1) {
      // escadaria de concreto alagada subindo para o escuro
      for (const s of [-0.95, 0.95]) this.box('concreteWall', 0.3, 2.9, 0.4, x + s, 1.45, wall - 0.2, 0, false);
      this.box('concreteWall', 2.2, 0.4, 0.4, x, 2.9, wall - 0.2, 0, false);
      this.batch.add('poolVoid', new THREE.PlaneGeometry(1.6, 2.7).rotateY(Math.PI), this.ox + x, 1.35, this.oz + wall - 0.01);
      for (let k = 0; k < 3; k++) this.block('concreteFloor', x - 0.8, wall - 1.6 + k * 0.5, x + 0.8, wall - 1.1 + k * 0.5, 0, 0.18 * (k + 1));
    } else if (from === 2) {
      // escotilha de manutenção e o cano estourado jorrando água limpa
      this.box('darkMetal', 1.1, 1.7, 0.08, x, 1.0, wall - 0.04, 0, false);
      this.box('rustMetal', 1.3, 0.1, 0.12, x, 1.9, wall - 0.06, 0, false);
      this.batch.add('rustPipe', cylinderGeometry(0.12, 4, this.lib.tile('rustPipe'), 10).rotateZ(Math.PI / 2), this.ox + x + 0.6, 2.7, this.oz + wall - 0.25);
      const jet = new THREE.CylinderGeometry(0.14, 0.32, 2.3, 12, 4, true);
      this.transparent.add('gush', jet, this.ox + x + 1.3, 2.7 - 1.15, this.oz + wall - 0.3);
    }
  }
}
