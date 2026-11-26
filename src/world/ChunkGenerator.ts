import * as THREE from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';
import type { Physics } from '@/physics/Physics';
import type { MaterialLibrary } from './materials';
import type { Fixture, LightSystem } from './LightSystem';
import { MeshBatch, boxGeometry, cylinderGeometry, flatGeometry, puddleGeometry, runToEnd } from './geometry';
import { hash3, mulberry32, pick } from './rng';
import { GUSH } from '@/pool/poolMaterials';

export const CHUNK = 32;
export const CELL = 4;
const N = CHUNK / CELL; // 8 células de 4 m por eixo

export type ChunkKind = 'L0' | 'HALL' | 'PARKING' | 'CORRIDORS' | 'ROOMS' | 'TUNNELS' | 'BOILER';

export const HEIGHTS: Record<ChunkKind, number> = {
  L0: 2.7,
  HALL: 7,
  PARKING: 3.0,
  CORRIDORS: 3.6,
  ROOMS: 3.4,
  TUNNELS: 2.6,
  BOILER: 2.9,
};

/** Setores do Level 2 (Sonhos de Tubulação). */
export const isL2 = (k: ChunkKind): boolean => k === 'TUNNELS' || k === 'BOILER';

/** Espessura das "paredes" do Level 2 (massa de concreto) e profundidade extra dos feixes de canos. */
const L2_THICK = 1.4;
/** Alturas das camadas de neblina (cada camada é um plano transparente de tela cheia: overdraw). */
const GROUND_FOG_LAYERS = [0.15, 0.6, 1.2];
const GROUND_FOG_LAYERS_L2 = [0.25, 0.95, 1.8];
const PIPE_DEPTH = 0.3;

export interface ChunkInfo {
  readonly cx: number;
  readonly cz: number;
  /** 0 = Level 0, 1 = Level 1, 2 = Level 2 (valores intermediários = transição). Fixado na primeira vez em que é visto. */
  readonly t: number;
  readonly kind: ChunkKind;
  /** Neblina rasteira (Level 1) ou vapor denso (Level 2). */
  readonly fog: boolean;
  readonly wallKey: string;
  /** 0..1: calor do setor (distorção térmica na imagem). */
  readonly heat: number;
}

/** Saída de vapor numa válvula. */
export interface Vent {
  readonly pos: THREE.Vector3;
  readonly dir: THREE.Vector3;
  /** Malha do jato (escondida fora do raio de visão do vapor). */
  readonly jet: THREE.Object3D;
}

/**
 * Passagem rara: para o Level ! (porta de emergência incomum ou "!" de tinta preta riscado)
 * ou para o Level 37 (porta de metal úmida, escadaria alagada ou escotilha com cano estourado).
 */
export interface Portal {
  readonly kind: 'door' | 'mark' | 'pool' | 'motion' | 'court';
  /** Aparência da passagem: Level 37 (door/stairs/hatch), Level 94 (painting/whiteDoor/ladder), Level 188 (bareWall/freight/humDoor). */
  readonly look?: 'door' | 'stairs' | 'hatch' | 'painting' | 'whiteDoor' | 'ladder' | 'bareWall' | 'freight' | 'humDoor';
  readonly collider: RAPIER.Collider;
}

export interface Rect {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
}

export type Loot = 'water' | 'battery' | null;

export interface Crate {
  readonly id: string;
  readonly group: THREE.Group;
  readonly lid: THREE.Object3D;
  readonly collider: RAPIER.Collider;
  loot: Loot;
  opened: boolean;
  anim: number;
}

export interface Puddle {
  x: number;
  z: number;
  r: number;
}

export interface Chunk {
  readonly info: ChunkInfo;
  readonly group: THREE.Group;
  readonly colliders: RAPIER.Collider[];
  readonly fixtures: Fixture[];
  readonly puddles: Puddle[];
  readonly spawnPoints: THREE.Vector3[];
  readonly crates: Crate[];
  readonly vents: Vent[];
  /** Pisos de grade metálica (passos metálicos). */
  readonly grates: Rect[];
  /** Máquinas que vibram (caldeiras). */
  readonly machines: THREE.Object3D[];
  readonly portals: Portal[];
}

export interface GenContext {
  readonly physics: Physics;
  readonly lights: LightSystem;
  readonly materials: MaterialLibrary;
  infoAt(cx: number, cz: number): ChunkInfo;
  isCrateOpened(id: string): boolean;
  readonly fogMaterial: THREE.Material;
  readonly tubeGeometry: THREE.BufferGeometry;
  readonly panelGeometry: THREE.BufferGeometry;
  readonly bulbGeometry: THREE.BufferGeometry;
  readonly fixtureMaterial: THREE.Material;
  readonly steamGeometry: THREE.BufferGeometry;
  /** Cilindro unitário compartilhado por todos os canos (InstancedMesh). */
  readonly pipeGeometry: THREE.BufferGeometry;
  readonly steamMaterial: THREE.Material;
}

/** Decide o tipo de um chunk a partir da coordenada e do nível de transição. */
export function makeChunkInfo(cx: number, cz: number, t: number, lib: MaterialLibrary): ChunkInfo {
  let kind: ChunkKind = 'L0';
  const u = Math.max(0, t - 1); // progresso Level 1 → Level 2
  if (u > 0 && hash3(cx, cz, 15) < u) {
    kind = hash3(cx, cz, 16) < 0.68 ? 'TUNNELS' : 'BOILER';
  } else if (hash3(cx, cz, 11) < t) {
    // Rumo ao Level 2 o espaço vai se fechando: salões e estacionamentos somem, corredores dominam
    const wHall = 0.3 * (1 - u);
    const wPark = 0.18 * (1 - u);
    const wCorr = 0.3 * (1 + u * 2);
    const wRoom = 0.22;
    const k = hash3(cx, cz, 12) * (wHall + wPark + wCorr + wRoom);
    kind = k < wHall ? 'HALL' : k < wHall + wPark ? 'PARKING' : k < wHall + wPark + wCorr ? 'CORRIDORS' : 'ROOMS';
  }
  const l2 = isL2(kind);
  const fog = kind !== 'L0' && hash3(cx, cz, 13) < (l2 ? 0.3 : 0.35);
  let wallKey = kind === 'L0' ? lib.wallpaperKey(Math.min(1, t)) : hash3(cx, cz, 14) < 0.5 ? 'concreteWall' : 'paintedBrick';
  if (l2 || (u > 0.5 && hash3(cx, cz, 17) < u)) wallKey = 'grimeConcrete';
  const heat = kind === 'BOILER' ? 1 : kind === 'TUNNELS' ? (hash3(cx, cz, 18) < 0.4 ? 0.7 : 0.2) : u * 0.3;
  return { cx, cz, t, kind, fog, wallKey, heat };
}

const Seg = { None: 0, Wall: 1, Door: 2 } as const;
type Seg = (typeof Seg)[keyof typeof Seg];

const WARM = new THREE.Color(1.0, 0.92, 0.76);
const COLD = new THREE.Color(0.8, 0.9, 1.0);
/** Fluorescente velha, amarelada/esverdeada. */
const SICK = new THREE.Color(0.92, 1.0, 0.55);
/** Lâmpada de serviço incandescente alaranjada. */
const ORANGE = new THREE.Color(1.0, 0.5, 0.16);

type FixtureStyle = 'panel' | 'tube' | 'bulb';

interface FixtureSpec {
  x: number;
  y: number;
  z: number;
  rotY: number;
  style: FixtureStyle;
  brightness: number;
  color?: THREE.Color;
}

const mod = (a: number, n: number) => ((a % n) + n) % n;

// Rascunho para compor matrizes de canos (sem alocar por cano)
const pipeMatrix = new THREE.Matrix4();
const pipeQuat = new THREE.Quaternion();
const pipeEuler = new THREE.Euler();
const pipePos = new THREE.Vector3();
const pipeScale = new THREE.Vector3();
const FORWARD = new THREE.Vector3(0, 0, -1);

/** Monta um chunk: geometria em lote, colliders, luminárias, poças, caixotes e pontos de spawn. */
export function buildChunk(info: ChunkInfo, ctx: GenContext): Chunk {
  return runToEnd(chunkBuildSteps(info, ctx));
}

/**
 * Mesma construção, fatiada: cada `next()` faz um pedaço pequeno (uma linha de paredes, um material
 * mesclado...). O mundo chama isso com orçamento de poucos ms por quadro — sem travadas ao andar.
 */
export function chunkBuildSteps(info: ChunkInfo, ctx: GenContext): Generator<void, Chunk, void> {
  return new ChunkBuilder(info, ctx).steps();
}

class ChunkBuilder {
  private readonly batch = new MeshBatch();
  private readonly colliders: RAPIER.Collider[] = [];
  private readonly fixtureSpecs: FixtureSpec[] = [];
  private readonly puddles: Puddle[] = [];
  private readonly crates: Crate[] = [];
  private readonly extra: THREE.Object3D[] = [];
  private readonly occ = new Uint8Array(N * N);
  private readonly rand: () => number;
  private readonly ox: number;
  private readonly oz: number;
  private readonly h: number;
  private readonly lib: MaterialLibrary;
  /** Segmentos de parede construídos (para encostar caixas). */
  private readonly wallSegs: { x: number; z: number; alongX: boolean; thick: number }[] = [];
  private readonly vents: Vent[] = [];
  private readonly grates: Rect[] = [];
  private readonly machines: THREE.Object3D[] = [];
  private readonly portals: Portal[] = [];
  /** Matrizes (16 floats cada) dos canos instanciados, por material. */
  private readonly pipes = new Map<string, number[]>();
  /** Progresso Level 1 → Level 2 deste chunk (0..1). */
  private readonly narrow: number;
  private tunnel: { service: number[]; room: { i: number; j: number } | null } | null = null;

  constructor(
    private readonly info: ChunkInfo,
    private readonly ctx: GenContext,
  ) {
    this.rand = mulberry32(Math.floor(hash3(info.cx, info.cz, 99) * 2 ** 31));
    this.ox = info.cx * CHUNK;
    this.oz = info.cz * CHUNK;
    this.h = HEIGHTS[info.kind];
    this.lib = ctx.materials;
    this.narrow = Math.min(1, Math.max(0, info.t - 1));
  }

  *steps(): Generator<void, Chunk, void> {
    const { info } = this;
    this.floorAndCeiling();
    this.headerBands();
    yield;
    yield* this.walls();
    switch (info.kind) {
      case 'L0':
        this.level0Content();
        break;
      case 'HALL':
        this.hallContent();
        break;
      case 'PARKING':
        this.parkingContent();
        break;
      case 'CORRIDORS':
        this.corridorContent();
        break;
      case 'ROOMS':
        this.roomContent();
        break;
      case 'TUNNELS':
      case 'BOILER':
        this.tunnelContent();
        break;
    }
    yield;
    if (this.narrow > 0 && !isL2(info.kind) && info.kind !== 'L0') this.transitionPipes();
    this.placePortal();
    this.placePoolPortal();
    this.placeMotionPortal();
    this.placeCourtPortal();
    this.puddlesPass();
    yield;

    const group = yield* this.batch.buildSteps((k) => this.lib.get(k));
    this.buildPipes(group);
    group.name = `chunk ${info.cx},${info.cz}`;
    const fixtures = this.makeFixtures(group);
    for (const o of this.extra) group.add(o);
    if (info.fog) this.groundFog(group);

    const spawnPoints: THREE.Vector3[] = [];
    for (let i = 0; i < N * N; i++) {
      if (this.occ[i]) continue;
      spawnPoints.push(new THREE.Vector3(this.ox + (i % N) * CELL + 2, 0, this.oz + Math.floor(i / N) * CELL + 2));
    }
    return {
      info,
      group,
      colliders: this.colliders,
      fixtures,
      puddles: this.puddles,
      spawnPoints,
      crates: this.crates,
      vents: this.vents,
      grates: this.grates,
      machines: this.machines,
      portals: this.portals,
    };
  }

  // ---------------------------------------------------------------- helpers

  private box(key: string, w: number, h: number, d: number, x: number, y: number, z: number, rotY = 0, collide = true): void {
    this.batch.add(key, boxGeometry(w, h, d, this.lib.tile(key)), x, y, z, rotY);
    if (collide) this.colliders.push(this.ctx.physics.addStaticBox({ x, y, z }, { x: w / 2, y: h / 2, z: d / 2 }, rotY));
  }

  /**
   * Cano/corrente: em vez de gerar e mesclar uma geometria por cilindro (caro: milhares por chunk no
   * Level 2), guarda só a matriz da instância; no fim vira uma InstancedMesh por material.
   * alongX=null → vertical.
   */
  private cyl(key: string, r: number, len: number, x: number, y: number, z: number, alongX: boolean | null): void {
    const rotZ = alongX === null ? 0 : Math.PI / 2;
    const rotY = alongX === false ? Math.PI / 2 : 0;
    pipeEuler.set(0, rotY, rotZ, 'YXZ');
    pipeQuat.setFromEuler(pipeEuler);
    pipeMatrix.compose(pipePos.set(x, y, z), pipeQuat, pipeScale.set(r, len, r));
    let list = this.pipes.get(key);
    if (!list) {
      list = [];
      this.pipes.set(key, list);
    }
    for (const e of pipeMatrix.elements) list.push(e);
  }

  /** Uma InstancedMesh por material de cano. */
  private buildPipes(group: THREE.Group): void {
    for (const [key, elements] of this.pipes) {
      const count = elements.length / 16;
      if (!count) continue;
      const mesh = new THREE.InstancedMesh(this.ctx.pipeGeometry, this.lib.instancedCylinder(key), count);
      mesh.instanceMatrix.array.set(elements);
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
      mesh.castShadow = false; // milhares de canos na passada de sombra custavam ~20% do quadro
      mesh.receiveShadow = true;
      group.add(mesh);
    }
    this.pipes.clear();
  }

  private cellIndex(lx: number, lz: number): number {
    const i = Math.floor(lx / CELL);
    const j = Math.floor(lz / CELL);
    if (i < 0 || j < 0 || i >= N || j >= N) return -1;
    return i + j * N;
  }

  private occupy(lx: number, lz: number): boolean {
    const idx = this.cellIndex(lx, lz);
    if (idx < 0 || this.occ[idx]) return false;
    this.occ[idx] = 1;
    return true;
  }

  private fixture(x: number, y: number, z: number, rotY: number, style: FixtureStyle, brightness: number, color?: THREE.Color): void {
    this.fixtureSpecs.push({ x: this.ox + x, y, z: this.oz + z, rotY, style, brightness, ...(color ? { color } : {}) });
  }

  // ---------------------------------------------------------------- estrutura

  private floorAndCeiling(): void {
    const { info, lib } = this;
    const l2 = isL2(info.kind);
    const floorKey = info.kind === 'L0' ? (info.t < 0.45 ? lib.carpetKey(info.t) : 'concreteFloor') : l2 ? 'grimeFloor' : 'concreteFloor';
    const ceilKey = info.kind === 'L0' && info.t < 0.7 ? 'ceilingTile' : l2 ? 'grimeCeiling' : 'concreteCeiling';
    this.batch.add(floorKey, flatGeometry(CHUNK, CHUNK, lib.tile(floorKey), true), this.ox + 16, 0, this.oz + 16);
    this.batch.add(ceilKey, flatGeometry(CHUNK, CHUNK, lib.tile(ceilKey), false), this.ox + 16, this.h, this.oz + 16);
    this.colliders.push(this.ctx.physics.addStaticBox({ x: this.ox + 16, y: -0.5, z: this.oz + 16 }, { x: 16, y: 0.5, z: 16 }));
  }

  /** Faixa de parede entre o teto deste chunk e o teto mais alto do vizinho. */
  private headerBands(): void {
    const { info } = this;
    const sides: [number, number, number, number, boolean][] = [
      [info.cx - 1, info.cz, this.ox, this.oz + 16, false],
      [info.cx + 1, info.cz, this.ox + CHUNK, this.oz + 16, false],
      [info.cx, info.cz - 1, this.ox + 16, this.oz, true],
      [info.cx, info.cz + 1, this.ox + 16, this.oz + CHUNK, true],
    ];
    for (const [ncx, ncz, x, z, alongX] of sides) {
      const nh = HEIGHTS[this.ctx.infoAt(ncx, ncz).kind];
      if (nh <= this.h) continue;
      const bh = nh - this.h;
      this.box('concreteWall', alongX ? CHUNK : 0.3, bh, alongX ? 0.3 : CHUNK, x, this.h + bh / 2, z, 0, false);
    }
  }

  private *walls(): Generator<void, void, void> {
    const { info } = this;
    const west = this.ctx.infoAt(info.cx - 1, info.cz);
    const south = this.ctx.infoAt(info.cx, info.cz - 1);
    const maze = info.kind === 'CORRIDORS' ? this.mazeWalls() : null;
    const rooms = info.kind === 'ROOMS' ? this.roomDoors() : null;
    const l2 = isL2(info.kind);
    const tunnels = l2 ? this.tunnelLayout() : null;
    const thinThick = 0.3 + this.narrow * 0.5;

    for (let axis = 0; axis < 2; axis++) {
      const alongX = axis === 1; // linhas z = const (paredes ao longo de X)
      for (let i = 0; i < N; i++) {
        for (let j = 0; j < N; j++) {
          let seg: Seg;
          let height = this.h;
          let key = info.wallKey;
          let thick = info.kind === 'L0' ? 0.15 : l2 ? L2_THICK : thinThick;
          const gLine = (alongX ? info.cz : info.cx) * N + i;
          const gSeg = (alongX ? info.cx : info.cz) * N + j;
          if (i === 0) {
            const other = alongX ? south : west;
            seg = boundarySeg(info.kind, other.kind, gLine, gSeg, alongX ? 202 : 201);
            height = Math.max(this.h, HEIGHTS[other.kind]);
            if (info.kind === 'HALL' || info.kind === 'PARKING') key = other.wallKey;
            if (info.kind === 'L0' && other.kind === 'L0') thick = 0.15;
            else if (l2 || isL2(other.kind)) thick = L2_THICK;
            else thick = thinThick;
            if (isL2(other.kind) && !l2) key = 'grimeConcrete';
          } else if (info.kind === 'L0') {
            seg = hash3(gLine, gSeg, alongX ? 102 : 101) < 0.28 ? Seg.Wall : Seg.None;
          } else if (maze) {
            seg = maze[axis]?.[i]?.[j] ? Seg.Wall : Seg.None;
          } else if (rooms) {
            seg = rooms[axis]?.[i]?.[j] ?? Seg.None;
          } else if (tunnels) {
            seg = tunnels[axis]?.[i]?.[j] ?? Seg.None;
          } else seg = Seg.None;
          if (seg === Seg.None) continue;

          const x = alongX ? this.ox + j * CELL + CELL / 2 : this.ox + i * CELL;
          const z = alongX ? this.oz + i * CELL : this.oz + j * CELL + CELL / 2;
          this.wallSegment(seg, x, z, alongX, height, thick, key, thick >= L2_THICK);
        }
        yield; // uma linha de paredes por etapa (o Level 2 tem feixes de canos em cada uma)
      }
    }
    // Blocos de canto: a massa de concreto entre os túneis
    if (l2) {
      const room = this.tunnel?.room;
      for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
        if (room && i === room.i + 1 && j === room.j + 1) continue;
        this.box(info.wallKey, L2_THICK, this.h, L2_THICK, this.ox + i * CELL, this.h / 2, this.oz + j * CELL);
      }
    }
  }

  private wallSegment(seg: Seg, x: number, z: number, alongX: boolean, height: number, thick: number, key: string, piped = false): void {
    const rot = alongX ? 0 : Math.PI / 2;
    const L = CELL + thick;
    if (seg === Seg.Wall) {
      if (piped) {
        // parede grossa coberta de canos: o collider inclui o feixe de tubulação dos dois lados
        this.batch.add(key, boxGeometry(L, height, thick, this.lib.tile(key)), x, height / 2, z, rot);
        this.colliders.push(this.ctx.physics.addStaticBox({ x, y: height / 2, z }, { x: L / 2, y: height / 2, z: thick / 2 + PIPE_DEPTH }, rot));
        for (const side of [-1, 1]) this.pipeBundle(x, z, alongX, thick, side);
      } else this.box(key, L, height, thick, x, height / 2, z, rot);
      this.wallSegs.push({ x: x - this.ox, z: z - this.oz, alongX, thick });
      return;
    }
    // Porta: duas laterais + verga + batente + folha de metal entreaberta
    const doorW = 1.3;
    const doorH = 2.2;
    const side = (L - doorW) / 2;
    const off = doorW / 2 + side / 2;
    const ax = alongX ? 1 : 0;
    const az = alongX ? 0 : 1;
    this.box(key, side, height, thick, x - ax * off, height / 2, z - az * off, rot);
    this.box(key, side, height, thick, x + ax * off, height / 2, z + az * off, rot);
    this.box(key, doorW, height - doorH, thick, x, doorH + (height - doorH) / 2, z, rot, false);
    // batente
    for (const s of [-1, 1]) {
      const fx = x + ax * s * (doorW / 2 - 0.04);
      const fz = z + az * s * (doorW / 2 - 0.04);
      this.box('darkMetal', 0.08, doorH, thick + 0.06, fx, doorH / 2, fz, rot, false);
    }
    this.box('darkMetal', doorW, 0.08, thick + 0.06, x, doorH, z, rot, false);
    // folha pesada, aberta num ângulo aleatório, presa na dobradiça (no Level 2: trancada ou entreaberta)
    const sign = this.rand() < 0.5 ? 1 : -1;
    const open = piped ? (this.rand() < 0.4 ? 0 : (0.12 + this.rand() * 0.12) * Math.PI * sign) : (0.35 + this.rand() * 0.45) * Math.PI * sign;
    const hx = x - ax * (doorW / 2 - 0.08);
    const hz = z - az * (doorW / 2 - 0.08);
    const ang = rot + open;
    const leafW = doorW - 0.14;
    const cx = hx + Math.cos(-ang) * (leafW / 2);
    const cz = hz + Math.sin(-ang) * (leafW / 2);
    this.box(piped ? 'rustPipe' : 'paintedMetal', leafW, doorH - 0.06, 0.06, cx, (doorH - 0.06) / 2, cz, ang);
  }

  // ---------------------------------------------------------------- Level 2

  /**
   * Túneis de manutenção: labirinto com tendência a seguir reto (corredores longos, bifurcações em T,
   * curvas cegas), becos sem saída viram quartos de serviço atrás de portas de aço, e no setor BOILER
   * um bloco 2×2 vira sala de caldeira.
   */
  private tunnelLayout(): Seg[][][] {
    const rand = mulberry32(Math.floor(hash3(this.info.cx, this.info.cz, 51) * 2 ** 31));
    const vx = Array.from({ length: N }, () => Array<Seg>(N).fill(Seg.Wall));
    const hz = Array.from({ length: N }, () => Array<Seg>(N).fill(Seg.Wall));
    const at = (g: Seg[][], i: number, j: number): Seg => g[i]?.[j] ?? Seg.Wall;
    const seen = new Uint8Array(N * N);
    const lastDir = new Int8Array(N * N).fill(-1);
    const start = Math.floor(rand() * N * N);
    const stack = [start];
    seen[start] = 1;
    while (stack.length) {
      const c = stack[stack.length - 1] ?? 0;
      const x = c % N;
      const z = Math.floor(c / N);
      const opts: [number, number][] = [];
      if (x > 0 && !seen[c - 1]) opts.push([c - 1, 0]);
      if (x < N - 1 && !seen[c + 1]) opts.push([c + 1, 1]);
      if (z > 0 && !seen[c - N]) opts.push([c - N, 2]);
      if (z < N - 1 && !seen[c + N]) opts.push([c + N, 3]);
      if (!opts.length) {
        stack.pop();
        continue;
      }
      let choice = opts.find((o) => o[1] === lastDir[c]);
      if (!choice || rand() > 0.62) choice = pick(rand, opts);
      const [next, dir] = choice;
      if (dir === 0) setAt(vx, x, z, Seg.None);
      else if (dir === 1) setAt(vx, x + 1, z, Seg.None);
      else if (dir === 2) setAt(hz, z, x, Seg.None);
      else setAt(hz, z + 1, x, Seg.None);
      lastDir[next] = dir;
      seen[next] = 1;
      stack.push(next);
    }
    for (let i = 1; i < N; i++) for (let j = 0; j < N; j++) {
      if (rand() < 0.07) setAt(vx, i, j, Seg.None);
      if (rand() < 0.07) setAt(hz, i, j, Seg.None);
    }
    let room: { i: number; j: number } | null = null;
    if (this.info.kind === 'BOILER') {
      const bi = 1 + Math.floor(rand() * 5);
      const bj = 1 + Math.floor(rand() * 5);
      setAt(vx, bi + 1, bj, Seg.None);
      setAt(vx, bi + 1, bj + 1, Seg.None);
      setAt(hz, bj + 1, bi, Seg.None);
      setAt(hz, bj + 1, bi + 1, Seg.None);
      room = { i: bi, j: bj };
    }
    const service: number[] = [];
    for (let x = 1; x < N - 1; x++) for (let z = 1; z < N - 1; z++) {
      if (room && x >= room.i && x <= room.i + 1 && z >= room.j && z <= room.j + 1) continue;
      const sides: [Seg[][], number, number][] = [
        [vx, x, z],
        [vx, x + 1, z],
        [hz, z, x],
        [hz, z + 1, x],
      ];
      const open = sides.filter(([g, i, j]) => at(g, i, j) === Seg.None);
      const only = open[0];
      if (open.length === 1 && only && rand() < 0.55) {
        setAt(only[0], only[1], only[2], Seg.Door);
        service.push(x + z * N);
      }
    }
    this.tunnel = { service, room };
    return [vx, hz];
  }

  /** Feixe de canos grossos e finos cobrindo uma face de parede + canos no teto rente a ela. */
  private pipeBundle(x: number, z: number, alongX: boolean, thick: number, side: number, count = 0): void {
    const h = this.h;
    const len = CELL + thick;
    const nx = alongX ? 0 : side;
    const nz = alongX ? side : 0;
    const n = count || 3 + Math.floor(this.rand() * 4);
    let y = 0.25 + this.rand() * 0.3;
    for (let k = 0; k < n && y < h - 0.35; k++) {
      const r = 0.035 + this.rand() * (this.rand() < 0.3 ? 0.13 : 0.06);
      const off = thick / 2 + r + 0.02;
      const key = this.rand() < 0.55 ? 'rustPipe' : 'oilyMetal';
      this.cyl(key, r, len, x + nx * off, y + r, z + nz * off, alongX);
      // abraçadeiras
      if (r > 0.08) this.box('oilyMetal', 0.06, r * 2 + 0.04, r * 2 + 0.04, x + nx * off, y + r, z + nz * off, alongX ? 0 : Math.PI / 2, false);
      y += r * 2 + 0.05 + this.rand() * 0.2;
    }
    // canos no teto correndo junto à parede
    for (let k = 0; k < 2; k++) {
      const r = 0.05 + this.rand() * 0.1;
      const off = thick / 2 + 0.3 + k * 0.35 + this.rand() * 0.1;
      this.cyl(this.rand() < 0.5 ? 'rustPipe' : 'oilyMetal', r, len, x + nx * off, h - 0.1 - r, z + nz * off, alongX);
    }
    const lx = x + nx * (thick / 2 + 0.22);
    const lz = z + nz * (thick / 2 + 0.22);
    const along = (this.rand() - 0.5) * (CELL - thick - 0.8);
    const px = lx + (alongX ? along : 0);
    const pz = lz + (alongX ? 0 : along);
    const roll = this.rand();
    if (roll < 0.12) {
      // registro (volante de válvula) enferrujado
      const wheel = new THREE.TorusGeometry(0.15, 0.022, 6, 14);
      this.batch.add('valveRed', wheel, px + nx * 0.12, 1.1 + this.rand() * 0.8, pz + nz * 0.12, alongX ? 0 : Math.PI / 2);
    } else if (roll < 0.2) {
      // manômetro (alguns com o vidro/ponteiro torto)
      const gy = 1.2 + this.rand() * 0.7;
      const face = new THREE.CylinderGeometry(0.09, 0.09, 0.05, 16);
      this.batch.add('oilyMetal', face, px + nx * 0.1, gy, pz + nz * 0.1, alongX ? 0 : Math.PI / 2, Math.PI / 2);
      this.batch.add('gaugeFace', new THREE.CircleGeometry(0.075, 16), px + nx * 0.128, gy, pz + nz * 0.128, alongX ? (side > 0 ? 0 : Math.PI) : side > 0 ? Math.PI / 2 : -Math.PI / 2);
    } else if (roll < 0.24 && this.isL2) {
      // vazamento de vapor quente
      const vy = 0.8 + this.rand() * 1.3;
      const pos = new THREE.Vector3(px + nx * 0.08, vy, pz + nz * 0.08);
      const dir = new THREE.Vector3(nx, -0.15 + this.rand() * 0.4, nz).normalize();
      const jet = new THREE.Mesh(this.ctx.steamGeometry, this.ctx.steamMaterial);
      jet.position.copy(pos);
      jet.quaternion.setFromUnitVectors(FORWARD, dir);
      jet.renderOrder = 3;
      jet.visible = false; // o HeatAndSteam liga só os próximos
      this.extra.push(jet);
      this.vents.push({ pos, dir, jet });
      this.batch.add('valveRed', new THREE.TorusGeometry(0.1, 0.018, 6, 12), pos.x, vy + 0.18, pos.z, alongX ? 0 : Math.PI / 2);
    }
  }

  private get isL2(): boolean {
    return isL2(this.info.kind);
  }

  private tunnelContent(): void {
    const h = this.h;
    const t = this.tunnel;
    const room = t?.room ?? null;
    // Luz fraca e irregular: fluorescentes velhas esverdeadas e lâmpadas de serviço laranja
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
      if (room && i >= room.i && i <= room.i + 1 && j >= room.j && j <= room.j + 1) continue;
      const r = this.rand();
      if (r < 0.3) this.fixture(i * CELL + 2, h - 0.5, j * CELL + 2, this.rand() < 0.5 ? 0 : Math.PI / 2, 'tube', 5, SICK);
      else if (r < 0.42) this.fixture(i * CELL + 2, h - 0.45, j * CELL + 2, 0, 'bulb', 3.5, ORANGE);
    }
    // Quartos de serviço: prateleiras enferrujadas, caixas abandonadas
    for (const c of t?.service ?? []) {
      const lx = (c % N) * CELL + 2;
      const lz = Math.floor(c / N) * CELL + 2;
      this.occ[c] = 1;
      this.shelf(lx, lz, this.rand() < 0.5 ? 0 : Math.PI / 2, 1.9, 0.5, 'rustPipe', false);
      if (this.rand() < 0.6) this.propCluster(lx + (this.rand() - 0.5) * 0.8, lz + (this.rand() - 0.5) * 0.8, this.rand() * 3, true, true);
    }
    if (room) this.boilerRoom(room.i, room.j);
  }

  /** Sala de caldeira 2×2 células: caldeira vibrando, grade no piso, condensação pingando. */
  private boilerRoom(ci: number, cj: number): void {
    const cxl = (ci + 1) * CELL;
    const czl = (cj + 1) * CELL;
    const x = this.ox + cxl;
    const z = this.oz + czl;
    for (const [a, b] of [
      [ci, cj],
      [ci + 1, cj],
      [ci, cj + 1],
      [ci + 1, cj + 1],
    ] as const)
      this.occ[a + b * N] = 1;

    // Grade metálica sobre o piso
    const half = CELL - L2_THICK / 2 - 0.1;
    this.grates.push({ x0: x - half, z0: z - half, x1: x + half, z1: z + half });
    for (let k = -half; k <= half; k += 0.12) this.batch.add('oilyMetal', boxGeometry(0.035, 0.04, half * 2, 1), x + k, 0.03, z);
    for (let k = -half; k <= half; k += 0.7) this.batch.add('oilyMetal', boxGeometry(half * 2, 0.05, 0.05, 1), x, 0.025, z + k);

    // Caldeira (grupo próprio para poder vibrar)
    const lib = this.lib;
    const boiler = new THREE.Group();
    boiler.position.set(x, 0, z);
    boiler.rotation.y = this.rand() < 0.5 ? 0 : Math.PI / 2;
    const mesh = (geo: THREE.BufferGeometry, key: string, px: number, py: number, pz: number, rx = 0, rz = 0) => {
      const m = new THREE.Mesh(geo, lib.get(key));
      m.position.set(px, py, pz);
      m.rotation.set(rx, 0, rz);
      m.castShadow = m.receiveShadow = true;
      boiler.add(m);
      return m;
    };
    mesh(cylinderGeometry(0.72, 2.6, lib.tile('rustPipe'), 20), 'rustPipe', 0, 1.0, 0, 0, Math.PI / 2);
    for (const s of [-1, 1]) mesh(boxGeometry(0.3, 0.5, 1.2, 1), 'oilyMetal', s * 0.9, 0.25, 0);
    mesh(boxGeometry(0.9, 1.5, 1.3, 1), 'oilyMetal', 1.65, 0.75, 0);
    for (const s of [-0.5, 0, 0.6]) mesh(cylinderGeometry(0.09, this.h - 1.4, 1), 'rustPipe', s, 1.4 + (this.h - 1.4) / 2, 0.2 * s);
    mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.05, 16), 'oilyMetal', -0.4, 1.0, 0.74, Math.PI / 2);
    mesh(new THREE.CircleGeometry(0.09, 16), 'gaugeFace', -0.4, 1.0, 0.77);
    boiler.userData.base = boiler.position.clone();
    this.machines.push(boiler);
    this.extra.push(boiler);
    this.colliders.push(this.ctx.physics.addStaticBox({ x, y: 1, z }, { x: 2.15, y: 1, z: 0.8 }, boiler.rotation.y));
    // Grelha da fornalha brilhando laranja
    const fx = boiler.rotation.y === 0 ? 2.12 : 0;
    const fz = boiler.rotation.y === 0 ? 0 : -2.12;
    this.fixture(cxl + fx, 0.7, czl + fz, 0, 'bulb', 4, ORANGE);
    this.fixture(cxl - 2.5, this.h - 0.35, czl - 2.5, 0, 'bulb', 3, ORANGE);
    // Condensação: poças em volta
    for (let k = 0; k < 3; k++) {
      const px = cxl + (this.rand() - 0.5) * 5;
      const pz = czl + (this.rand() < 0.5 ? -2.6 : 2.6);
      const r = 0.4 + this.rand() * 0.5;
      this.batch.add('puddle', puddleGeometry(r, this.rand), this.ox + px, 0.06, this.oz + pz, this.rand() * 3);
      this.puddles.push({ x: this.ox + px, z: this.oz + pz, r });
    }
  }

  /** Raramente: porta de saída de emergência incomum ou "!" riscado de tinta preta numa parede. */
  private placePortal(): void {
    const { info } = this;
    const chance = info.kind === 'L0' ? 0.035 : isL2(info.kind) ? 0.05 : 0.04;
    if (hash3(info.cx, info.cz, 333) > chance || !this.wallSegs.length) return;
    for (let tries = 0; tries < 6; tries++) {
      const s = this.wallSegs[Math.floor(this.rand() * this.wallSegs.length)];
      if (!s) continue;
      const side = this.rand() < 0.5 ? -1 : 1;
      const nx = s.alongX ? 0 : side;
      const nz = s.alongX ? side : 0;
      const off = s.thick / 2 + (s.thick >= L2_THICK ? PIPE_DEPTH : 0) + 0.03;
      const lx = s.x + nx * off;
      const lz = s.z + nz * off;
      if (lx < 0.5 || lz < 0.5 || lx > CHUNK - 0.5 || lz > CHUNK - 0.5) continue;
      if (!this.occupy(lx + nx * 1.5, lz + nz * 1.5)) continue;
      const x = this.ox + lx;
      const z = this.oz + lz;
      const rotY = Math.atan2(nx, nz);
      const kind: Portal['kind'] = this.rand() < 0.5 ? 'door' : 'mark';
      if (kind === 'door') {
        this.box('emergencyDoor', 1.0, 2.1, 0.06, x, 1.05, z, rotY, false);
        for (const sx of [-0.55, 0.55]) this.box('darkMetal', 0.08, 2.2, 0.1, x + Math.cos(rotY) * sx, 1.1, z - Math.sin(rotY) * sx, rotY, false);
        this.box('darkMetal', 1.18, 0.08, 0.1, x, 2.18, z, rotY, false);
        this.box('rustPipe', 0.8, 0.06, 0.08, x + nx * 0.06, 1.0, z + nz * 0.06, rotY, false);
        this.batch.add('exclaimSign', new THREE.PlaneGeometry(0.32, 0.4), x + nx * 0.07, 2.5, z + nz * 0.07, rotY);
      } else {
        this.batch.add('exclaimMark', new THREE.PlaneGeometry(0.9, 1.15), x + nx * 0.01, 1.35, z + nz * 0.01, rotY);
      }
      const collider = this.ctx.physics.addStaticBox(
        { x: x + nx * 0.03, y: kind === 'door' ? 1.05 : 1.35, z: z + nz * 0.03 },
        { x: kind === 'door' ? 0.5 : 0.45, y: kind === 'door' ? 1.05 : 0.6, z: 0.04 },
        rotY,
      );
      this.colliders.push(collider);
      this.portals.push({ kind, collider });
      return;
    }
  }

  /**
   * Raramente: passagem para o Level 37, com a cara do nível onde está —
   * Level 0: porta de metal úmida com água escorrendo por baixo e o carpete virando azulejo;
   * Level 1: escadaria de concreto alagada descendo para uma luz azulada;
   * Level 2: escotilha de manutenção com um cano estourado jorrando água limpa.
   */
  private placePoolPortal(): void {
    const { info } = this;
    const l2 = isL2(info.kind);
    // fora das zonas de transição (o mundo ainda está mudando ali)
    if (info.t % 1 > 0.05 && info.t % 1 < 0.95) return;
    const chance = info.kind === 'L0' ? 0.045 : l2 ? 0.06 : 0.05;
    if (hash3(info.cx, info.cz, 377) > chance || !this.wallSegs.length) return;
    const look: NonNullable<Portal['look']> = info.kind === 'L0' ? 'door' : l2 ? 'hatch' : 'stairs';
    for (let tries = 0; tries < 8; tries++) {
      const s = this.wallSegs[Math.floor(this.rand() * this.wallSegs.length)];
      if (!s) continue;
      const side = this.rand() < 0.5 ? -1 : 1;
      const nx = s.alongX ? 0 : side;
      const nz = s.alongX ? side : 0;
      const off = s.thick / 2 + (s.thick >= L2_THICK ? PIPE_DEPTH : 0) + 0.03;
      const lx = s.x + nx * off;
      const lz = s.z + nz * off;
      if (lx < 1 || lz < 1 || lx > CHUNK - 1 || lz > CHUNK - 1) continue;
      if (!this.occupy(lx + nx * 1.5, lz + nz * 1.5)) continue;
      const x = this.ox + lx;
      const z = this.oz + lz;
      const rotY = Math.atan2(nx, nz);
      const ax = Math.cos(rotY);
      const az = -Math.sin(rotY);
      const out = (d: number, y: number, a = 0) => [x + nx * d + ax * a, y, z + nz * d + az * a] as const;
      if (look === 'door') {
        this.box('paintedMetal', 1.0, 2.1, 0.06, x, 1.05, z, rotY, false);
        for (const sx of [-0.55, 0.55]) this.box('darkMetal', 0.08, 2.2, 0.1, x + ax * sx, 1.1, z + az * sx, rotY, false);
        this.box('darkMetal', 1.18, 0.08, 0.1, x, 2.18, z, rotY, false);
        this.box('rustMetal', 0.12, 0.05, 0.06, ...out(0.07, 1.0, 0.34), rotY, false);
        // fresta de luz azul e água escorrendo por baixo da porta; o carpete encharcado dá lugar a azulejo
        this.batch.add('poolGlow', new THREE.PlaneGeometry(0.98, 0.03), ...out(0.035, 0.02), rotY);
        const [tx, , tz] = out(0.45, 0.004);
        this.batch.add('poolTile', flatGeometry(1.1, 0.8, this.lib.tile('poolTile'), true).rotateY(rotY), tx, 0.006, tz);
        const [px, , pz] = out(1.1, 0);
        this.batch.add('puddle', puddleGeometry(1.0, this.rand), px, 0.07, pz, this.rand() * 3);
        this.puddles.push({ x: px, z: pz, r: 1.0 });
      } else if (look === 'stairs') {
        // vão de escada com moldura de concreto; lá embaixo, água e azulejo iluminados de azul
        for (const sx of [-0.95, 0.95]) this.box('concreteWall', 0.3, 2.6, 0.35, x + ax * sx, 1.3, z + az * sx, rotY, false);
        this.box('concreteWall', 2.2, 0.35, 0.35, x, 2.6, z, rotY, false);
        this.batch.add('poolVoid', new THREE.PlaneGeometry(1.6, 2.45), ...out(0.03, 1.22), rotY);
        this.batch.add('poolGlow', new THREE.PlaneGeometry(1.6, 0.5), ...out(0.04, 0.25), rotY);
        for (let k = 0; k < 3; k++) {
          const [sx, , sz] = out(0.25 + k * 0.4, 0);
          this.box('concreteFloor', 1.5, 0.08, 0.4, sx, 0.04 - k * 0.02, sz, rotY, false);
        }
        const [px, , pz] = out(1.2, 0);
        this.batch.add('puddle', puddleGeometry(1.2, this.rand), px, 0.07, pz, this.rand() * 3);
        this.puddles.push({ x: px, z: pz, r: 1.2 });
      } else {
        // escotilha redonda de manutenção e o cano estourado acima dela
        this.box('darkMetal', 1.1, 1.6, 0.08, x, 0.95, z, rotY, false);
        this.box('rustMetal', 1.25, 0.1, 0.12, x, 1.8, z, rotY, false);
        this.box('valveRed', 0.5, 0.05, 0.08, ...out(0.08, 1.0), rotY, false);
        const [cx, , cz] = out(0.25, 2.25);
        this.batch.add('rustPipe', cylinderGeometry(0.11, 2.4, this.lib.tile('rustPipe'), 10).rotateZ(Math.PI / 2).rotateY(rotY), cx, 2.25, cz);
        const jet = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.3, 2.15, 12, 4, true), GUSH);
        const [jx, , jz] = out(0.35, 0, 0.55);
        jet.position.set(jx, 2.25 - 1.08, jz);
        this.extra.push(jet);
        const [px, , pz] = out(0.9, 0, 0.4);
        this.batch.add('puddle', puddleGeometry(1.3, this.rand), px, 0.07, pz, this.rand() * 3);
        this.puddles.push({ x: px, z: pz, r: 1.3 });
      }
      const collider = this.ctx.physics.addStaticBox({ x: x + nx * 0.04, y: 1.05, z: z + nz * 0.04 }, { x: 0.55, y: 1.05, z: 0.05 }, rotY);
      this.colliders.push(collider);
      this.portals.push({ kind: 'pool', look, collider });
      return;
    }
  }

  /**
   * Raramente: passagem para o Level 94 —
   * Level 0: papel de parede rasgado revelando um desenho infantil de uma casa sob céu azul;
   * Level 1: porta de saída de emergência comum, pintada de branco, com luz do dia nas frestas;
   * Level 2: escada de serviço vertical subindo para uma luz branca forte.
   */
  private placeMotionPortal(): void {
    const { info } = this;
    const l2 = isL2(info.kind);
    if (info.t % 1 > 0.05 && info.t % 1 < 0.95) return;
    const chance = info.kind === 'L0' ? 0.04 : l2 ? 0.05 : 0.045;
    if (hash3(info.cx, info.cz, 391) > chance || !this.wallSegs.length) return;
    const look: NonNullable<Portal['look']> = info.kind === 'L0' ? 'painting' : l2 ? 'ladder' : 'whiteDoor';
    for (let tries = 0; tries < 8; tries++) {
      const s = this.wallSegs[Math.floor(this.rand() * this.wallSegs.length)];
      if (!s) continue;
      const side = this.rand() < 0.5 ? -1 : 1;
      const nx = s.alongX ? 0 : side;
      const nz = s.alongX ? side : 0;
      const off = s.thick / 2 + (s.thick >= L2_THICK ? PIPE_DEPTH : 0) + 0.03;
      const lx = s.x + nx * off;
      const lz = s.z + nz * off;
      if (lx < 1 || lz < 1 || lx > CHUNK - 1 || lz > CHUNK - 1) continue;
      if (!this.occupy(lx + nx * 1.5, lz + nz * 1.5)) continue;
      const x = this.ox + lx;
      const z = this.oz + lz;
      const rotY = Math.atan2(nx, nz);
      const ax = Math.cos(rotY);
      const az = -Math.sin(rotY);
      const out = (d: number, y: number, a = 0) => [x + nx * d + ax * a, y, z + nz * d + az * a] as const;
      if (look === 'painting') {
        this.batch.add('mPainting', new THREE.PlaneGeometry(1.5, 1.7), ...out(0.012, 1.25), rotY);
        // tiras de papel caídas no carpete
        for (let k = 0; k < 3; k++) {
          const [px, , pz] = out(0.3 + this.rand() * 0.6, 0, (this.rand() - 0.5) * 1.2);
          this.batch.add(this.lib.wallpaperKey(0), flatGeometry(0.25, 0.12, 1, true).rotateY(this.rand() * 3), px, 0.01, pz);
        }
      } else if (look === 'whiteDoor') {
        this.box('poolWhiteDoor', 1.0, 2.1, 0.06, x, 1.05, z, rotY, false);
        for (const sx of [-0.56, 0.56]) this.box('mTrim', 0.1, 2.2, 0.1, x + ax * sx, 1.1, z + az * sx, rotY, false);
        this.box('mTrim', 1.22, 0.1, 0.1, x, 2.18, z, rotY, false);
        this.box('darkMetal', 0.8, 0.06, 0.08, ...out(0.07, 1.05), rotY, false);
        this.batch.add('mDaylight', new THREE.PlaneGeometry(1.0, 0.03), ...out(0.035, 0.02), rotY);
        this.batch.add('mDaylight', new THREE.PlaneGeometry(0.025, 2.05), ...out(0.035, 1.05, 0.5), rotY);
      } else {
        // escada marinheiro até um alçapão no teto, com luz branca forte lá em cima
        const top = this.h;
        for (const sx of [-0.25, 0.25]) this.box('darkMetal', 0.05, top, 0.05, ...out(0.18, top / 2, sx), rotY, false);
        for (let y = 0.3; y < top - 0.1; y += 0.3) this.box('rustMetal', 0.5, 0.035, 0.035, ...out(0.18, y), rotY, false);
        const [lx2, , lz2] = out(0.4, top);
        this.batch.add('mDaylight', new THREE.PlaneGeometry(0.9, 0.9).rotateX(Math.PI / 2), lx2, top - 0.01, lz2);
        this.box('darkMetal', 1.1, 0.06, 1.1, lx2, top - 0.03, lz2, 0, false);
      }
      const collider = this.ctx.physics.addStaticBox({ x: x + nx * 0.1, y: 1.05, z: z + nz * 0.1 }, { x: 0.55, y: 1.05, z: 0.08 }, rotY);
      this.colliders.push(collider);
      this.portals.push({ kind: 'motion', look, collider });
      return;
    }
  }

  /**
   * Raramente: passagem para o Level 188 —
   * Level 0: trecho de parede onde o papel amarelo foi arrancado, revelando concreto cinza e uma porta de metal pesada;
   * Level 1: elevador de carga enferrujado do depósito, com o indicador de andar aceso;
   * Level 2: porta de manutenção com luz fria vazando por baixo, sob canos que zumbem agudo.
   */
  private placeCourtPortal(): void {
    const { info } = this;
    const l2 = isL2(info.kind);
    if (info.t % 1 > 0.05 && info.t % 1 < 0.95) return;
    const chance = info.kind === 'L0' ? 0.04 : l2 ? 0.05 : 0.045;
    if (hash3(info.cx, info.cz, 409) > chance || !this.wallSegs.length) return;
    const look: NonNullable<Portal['look']> = info.kind === 'L0' ? 'bareWall' : l2 ? 'humDoor' : 'freight';
    for (let tries = 0; tries < 8; tries++) {
      const s = this.wallSegs[Math.floor(this.rand() * this.wallSegs.length)];
      if (!s) continue;
      const side = this.rand() < 0.5 ? -1 : 1;
      const nx = s.alongX ? 0 : side;
      const nz = s.alongX ? side : 0;
      const off = s.thick / 2 + (s.thick >= L2_THICK ? PIPE_DEPTH : 0) + 0.03;
      const lx = s.x + nx * off;
      const lz = s.z + nz * off;
      if (lx < 1.2 || lz < 1.2 || lx > CHUNK - 1.2 || lz > CHUNK - 1.2) continue;
      if (!this.occupy(lx + nx * 1.5, lz + nz * 1.5)) continue;
      const x = this.ox + lx;
      const z = this.oz + lz;
      const rotY = Math.atan2(nx, nz);
      const ax = Math.cos(rotY);
      const az = -Math.sin(rotY);
      const out = (d: number, y: number, a = 0) => [x + nx * d + ax * a, y, z + nz * d + az * a] as const;
      if (look === 'bareWall') {
        // papel de parede arrancado: concreto cinza à mostra, tiras penduradas nas bordas e no carpete
        this.box('concreteWall', 2.3, 2.62, 0.02, ...out(0.012, 1.31), rotY, false);
        for (const sx of [-1.2, 1.2]) this.batch.add(this.lib.wallpaperKey(0), new THREE.PlaneGeometry(0.18, 1.4), ...out(0.03, 1.6, sx), rotY + sx * 0.25);
        for (let k = 0; k < 4; k++) {
          const [px, , pz] = out(0.3 + this.rand() * 0.8, 0, (this.rand() - 0.5) * 2);
          this.batch.add(this.lib.wallpaperKey(0), flatGeometry(0.35, 0.16, 1, true).rotateY(this.rand() * 3), px, 0.012, pz);
        }
        this.box('cHeavyDoor', 1.15, 2.25, 0.07, ...out(0.05, 1.125), rotY, false);
        for (const sx of [-0.63, 0.63]) this.box('darkMetal', 0.1, 2.35, 0.1, ...out(0.05, 1.17, sx), rotY, false);
        this.box('darkMetal', 1.36, 0.1, 0.1, ...out(0.05, 2.3), rotY, false);
        this.box('rustMetal', 0.85, 0.07, 0.07, ...out(0.11, 1.08), rotY, false);
        for (const sx of [-0.45, 0.45]) for (const y of [0.35, 1.2, 2.0]) this.box('darkMetal', 0.06, 0.06, 0.03, ...out(0.1, y, sx), rotY, false);
      } else if (look === 'freight') {
        // elevador de carga: portas de aço enferrujadas, moldura grossa, painel e indicador âmbar
        this.box('rustMetal', 2.2, 2.5, 0.06, ...out(0.05, 1.25), rotY, false);
        this.box('darkMetal', 0.03, 2.5, 0.08, ...out(0.08, 1.25), rotY, false);
        for (const sx of [-1.22, 1.22]) this.box('darkMetal', 0.25, 2.9, 0.2, ...out(0.1, 1.45, sx), rotY, false);
        this.box('darkMetal', 2.7, 0.35, 0.2, ...out(0.1, 2.72), rotY, false);
        this.box('paintYellow', 2.2, 0.1, 0.02, ...out(0.09, 0.05), rotY, false);
        this.box('darkMetal', 0.2, 0.35, 0.06, ...out(0.1, 1.25, 1.55), rotY, false);
        this.box('cIndicator', 0.08, 0.08, 0.03, ...out(0.14, 1.32, 1.55), rotY, false);
        this.box('cIndicator', 0.5, 0.12, 0.03, ...out(0.2, 2.72), rotY, false);
      } else {
        // porta de manutenção cinza, faixa de luz fria vazando por baixo, canos que zumbem acima
        this.box('paintedMetal', 1.0, 2.05, 0.06, ...out(0.05, 1.025), rotY, false);
        for (const sx of [-0.55, 0.55]) this.box('darkMetal', 0.08, 2.15, 0.1, ...out(0.05, 1.07, sx), rotY, false);
        this.box('darkMetal', 1.18, 0.08, 0.1, ...out(0.05, 2.12), rotY, false);
        this.box('valveRed', 0.12, 0.05, 0.06, ...out(0.1, 1.0, 0.34), rotY, false);
        this.batch.add('cColdLight', new THREE.PlaneGeometry(1.0, 0.035), ...out(0.085, 0.018), rotY);
        const [lx2, , lz2] = out(0.6, 0.002);
        this.batch.add('cColdLight', flatGeometry(0.9, 0.5, 1, true).rotateY(rotY), lx2, 0.004, lz2);
        for (let k = 0; k < 3; k++) {
          const [cx, , cz] = out(0.18 + k * 0.17, 0);
          this.batch.add('rustPipe', cylinderGeometry(0.06 + k * 0.015, 3.2, this.lib.tile('rustPipe'), 10).rotateZ(Math.PI / 2).rotateY(rotY), cx, 2.35 + k * 0.12, cz);
        }
      }
      const collider = this.ctx.physics.addStaticBox({ x: x + nx * 0.1, y: 1.1, z: z + nz * 0.1 }, { x: look === 'freight' ? 1.1 : 0.58, y: 1.1, z: 0.08 }, rotY);
      this.colliders.push(collider);
      this.portals.push({ kind: 'court', look, collider });
      return;
    }
  }

  /** Transição Level 1 → 2: canos brotando nas paredes e no teto do concreto aberto. */
  private transitionPipes(): void {
    const u = this.narrow;
    for (const s of this.wallSegs) {
      if (this.rand() > u * 0.9) continue;
      const side = this.rand() < 0.5 ? -1 : 1;
      this.pipeBundle(this.ox + s.x, this.oz + s.z, s.alongX, s.thick, side, 2 + Math.floor(u * 4));
    }
  }

  /** Labirinto perfeito (DFS) em 8×8 células + 15% de paredes extras removidas (gera laços). */
  private mazeWalls(): boolean[][][] {
    const rand = mulberry32(Math.floor(hash3(this.info.cx, this.info.cz, 31) * 2 ** 31));
    const vx = Array.from({ length: N }, () => Array<boolean>(N).fill(true));
    const hz = Array.from({ length: N }, () => Array<boolean>(N).fill(true));
    const seen = new Uint8Array(N * N);
    const stack: number[] = [Math.floor(rand() * N * N)];
    seen[stack[0] ?? 0] = 1;
    while (stack.length) {
      const c = stack[stack.length - 1] ?? 0;
      const x = c % N;
      const z = Math.floor(c / N);
      const opts: [number, number][] = [];
      if (x > 0 && !seen[c - 1]) opts.push([c - 1, 0]);
      if (x < N - 1 && !seen[c + 1]) opts.push([c + 1, 1]);
      if (z > 0 && !seen[c - N]) opts.push([c - N, 2]);
      if (z < N - 1 && !seen[c + N]) opts.push([c + N, 3]);
      if (!opts.length) {
        stack.pop();
        continue;
      }
      const [next, dir] = pick(rand, opts);
      if (dir === 0) setAt(vx, x, z, false);
      else if (dir === 1) setAt(vx, x + 1, z, false);
      else if (dir === 2) setAt(hz, z, x, false);
      else setAt(hz, z + 1, x, false);
      seen[next] = 1;
      stack.push(next);
    }
    for (let i = 1; i < N; i++) for (let j = 0; j < N; j++) {
      if (rand() < 0.15) setAt(vx, i, j, false);
      if (rand() < 0.15) setAt(hz, i, j, false);
    }
    return [vx, hz];
  }

  /** Salas de 8×8 m (2×2 células) ligadas por portas formando uma árvore + portas extras. */
  private roomDoors(): Seg[][][] {
    const rand = mulberry32(Math.floor(hash3(this.info.cx, this.info.cz, 41) * 2 ** 31));
    const R = N / 2;
    const vx = Array.from({ length: N }, () => Array<Seg>(N).fill(Seg.None));
    const hz = Array.from({ length: N }, () => Array<Seg>(N).fill(Seg.None));
    for (let i = 2; i < N; i += 2) for (let j = 0; j < N; j++) {
      setAt(vx, i, j, Seg.Wall);
      setAt(hz, i, j, Seg.Wall);
    }
    const door = (grid: Seg[][], line: number, room: number) => setAt(grid, line, room * 2 + (rand() < 0.5 ? 0 : 1), Seg.Door);
    const seen = new Uint8Array(R * R);
    const stack = [0];
    seen[0] = 1;
    while (stack.length) {
      const c = stack[stack.length - 1] ?? 0;
      const x = c % R;
      const z = Math.floor(c / R);
      const opts: [number, number][] = [];
      if (x > 0 && !seen[c - 1]) opts.push([c - 1, 0]);
      if (x < R - 1 && !seen[c + 1]) opts.push([c + 1, 1]);
      if (z > 0 && !seen[c - R]) opts.push([c - R, 2]);
      if (z < R - 1 && !seen[c + R]) opts.push([c + R, 3]);
      if (!opts.length) {
        stack.pop();
        continue;
      }
      const [next, dir] = pick(rand, opts);
      if (dir === 0) door(vx, x * 2, z);
      else if (dir === 1) door(vx, (x + 1) * 2, z);
      else if (dir === 2) door(hz, z * 2, x);
      else door(hz, (z + 1) * 2, x);
      seen[next] = 1;
      stack.push(next);
    }
    for (let i = 2; i < N; i += 2) for (let r = 0; r < R; r++) {
      if (rand() < 0.3) door(vx, i, r);
      if (rand() < 0.3) door(hz, i, r);
    }
    return [vx, hz];
  }

  // ---------------------------------------------------------------- conteúdo por setor

  private level0Content(): void {
    const { info } = this;
    const brightness = 8;
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
      if ((i + j) % 2 === 0) this.fixture(i * CELL + 2, this.h - 0.02, j * CELL + 2, 0, info.t < 0.6 ? 'panel' : 'tube', brightness);
    }
    // Na transição o Level 0 começa a "apodrecer": caixas de papelão aparecem encostadas
    if (info.t > 0.4) this.propsAgainstWalls(0.08 * info.t, false);
  }

  private hallContent(): void {
    const h = this.h;
    // Pilastras grossas em grade simétrica (8 m), com faixa de proteção pintada
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
      const x = this.ox + 4 + i * 8;
      const z = this.oz + 4 + j * 8;
      this.box('concreteWall', 0.9, h, 0.9, x, h / 2, z);
      this.box('paintYellow', 0.94, 0.9, 0.94, x, 0.45, z, 0, false);
    }
    // Vigas metálicas expostas
    for (let j = 0; j < 4; j++) this.box('darkMetal', CHUNK, 0.55, 0.3, this.ox + 16, h - 0.28, this.oz + 4 + j * 8, 0, false);
    for (let i = 0; i < 4; i++) this.box('darkMetal', 0.3, 0.4, CHUNK, this.ox + 4 + i * 8, h - 0.75, this.oz + 16, 0, false);
    // Tubulações e duto de ventilação
    const pipes = 2 + Math.floor(this.rand() * 3);
    for (let p = 0; p < pipes; p++) {
      const r = 0.07 + this.rand() * 0.12;
      this.cyl('rustMetal', r, CHUNK, this.ox + 16, h - 1.1 - p * 0.35, this.oz + 1 + this.rand() * 30, true);
    }
    if (this.rand() < 0.7) this.box('ductMetal', CHUNK, 0.6, 0.9, this.ox + 16, h - 1.7, this.oz + 2 + this.rand() * 28, 0, false);

    // Luminárias penduradas por correntes
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
      const x = i * 8;
      const z = j * 8;
      const y = 5.2;
      this.fixture(x, y, z, Math.PI / 2, 'tube', 26);
      for (const s of [-0.5, 0.5]) this.cyl('darkMetal', 0.01, h - y - 0.75, this.ox + x, (h - 0.75 + y) / 2, this.oz + z + s, null);
    }
    // Estantes de armazém, caixas e escadas que não levam a lugar nenhum
    // Centros dos blocos entre pilastras: 8, 16, 24
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
      const r = this.rand();
      const lx = 8 + i * 8;
      const lz = 8 + j * 8;
      if (r < 0.22) this.shelf(lx, lz, this.rand() < 0.5 ? 0 : Math.PI / 2);
      else if (r < 0.3) this.stairs(lx, lz + 2.4);
      else if (r < 0.55) this.propCluster(lx + (this.rand() - 0.5) * 3, lz + (this.rand() - 0.5) * 3, this.rand() * Math.PI, true);
    }
  }

  private parkingContent(): void {
    const h = this.h;
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
      const x = this.ox + 4 + i * 8;
      const z = this.oz + 4 + j * 8;
      this.box('concreteWall', 0.7, h, 0.7, x, h / 2, z);
      this.box('paintYellow', 0.74, 1.2, 0.74, x, 0.6, z, 0, false);
    }
    for (let j = 0; j < 4; j++) this.box('concreteCeiling', CHUNK, 0.4, 0.5, this.ox + 16, h - 0.2, this.oz + 4 + j * 8, 0, false);
    this.cyl('rustMetal', 0.05, CHUNK, this.ox + 16, h - 0.55, this.oz + 10, true);
    this.cyl('rustMetal', 0.12, CHUNK, this.ox + 16, h - 0.65, this.oz + 26.5, true);

    // Vagas (faixas brancas desbotadas) na fileira central, faixa amarela tracejada nas pistas
    for (let k = 0; k <= 12; k++) {
      const x = this.ox + 0.6 + k * 2.55;
      this.batch.add('stripeWhite', flatGeometry(0.12, 5, 1, true), x, 0.004, this.oz + 16);
      if (k < 12 && this.rand() < 0.35) {
        const g = new THREE.PlaneGeometry(1.2 + this.rand(), 1 + this.rand() * 1.2).rotateX(-Math.PI / 2);
        this.batch.add('oil', g, x + 1.27, 0.006, this.oz + 16 + (this.rand() - 0.5) * 2, this.rand() * Math.PI);
      }
      if (k < 12 && this.rand() < 0.5) this.box('concreteWall', 1.5, 0.12, 0.2, x + 1.27, 0.06, this.oz + 18.2, 0, false);
    }
    for (const lz of [8, 24]) for (let k = 0; k < 8; k++) {
      this.batch.add('stripeYellow', flatGeometry(2, 0.14, 1, true), this.ox + 1 + k * 4, 0.004, this.oz + lz);
    }
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) this.fixture(i * 8, h - 0.06, j * 8, 0, 'tube', 10);
    for (let k = 0; k < 3; k++) if (this.rand() < 0.5) this.propCluster(2 + this.rand() * 28, 12 + this.rand() * 0.5, this.rand() * 6, false);
  }

  private corridorContent(): void {
    const h = this.h;
    for (let j = 0; j < N; j++) this.box('darkMetal', CHUNK, 0.3, 0.2, this.ox + 16, h - 0.15, this.oz + j * CELL, 0, false);
    // Canos correndo ao longo das paredes
    for (const s of this.wallSegs) {
      if (this.rand() < 0.55) {
        const off = s.thick / 2 + 0.25;
        const side = this.rand() < 0.5 ? -1 : 1;
        const x = this.ox + s.x + (s.alongX ? 0 : side * off);
        const z = this.oz + s.z + (s.alongX ? side * off : 0);
        this.cyl('rustMetal', 0.08, CELL + 0.3, x, h - 0.5, z, s.alongX);
        if (this.rand() < 0.5) this.cyl('rustMetal', 0.05, CELL + 0.3, x, h - 0.8, z, s.alongX);
      } else if (this.rand() < 0.15) {
        const side = this.rand() < 0.5 ? -1 : 1;
        const off = s.thick / 2 + 0.03;
        this.box('ductMetal', s.alongX ? 0.8 : 0.06, 0.5, s.alongX ? 0.06 : 0.8, this.ox + s.x + (s.alongX ? 0 : side * off), h - 1.2, this.oz + s.z + (s.alongX ? side * off : 0), 0, false);
      }
    }
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
      if (this.rand() < 0.42) this.fixture(i * CELL + 2, h - 0.08, j * CELL + 2, this.rand() < 0.5 ? 0 : Math.PI / 2, 'tube', 9 * (1 - this.narrow * 0.4));
    }
    this.propsAgainstWalls(0.2, true);
  }

  private roomContent(): void {
    const h = this.h;
    for (let ri = 0; ri < 4; ri++) for (let rj = 0; rj < 4; rj++) {
      const lx = ri * 8 + 4;
      const lz = rj * 8 + 4;
      this.fixture(lx, h - 0.08, lz, this.rand() < 0.5 ? 0 : Math.PI / 2, 'tube', 9 * (1 - this.narrow * 0.4));
      const r = this.rand();
      if (r < 0.16) this.stairs(lx + 1.6, lz + 3.0);
      else if (r < 0.4) this.shelf(lx, lz + 2.2, 0);
    }
    this.propsAgainstWalls(0.25, true);
  }

  // ---------------------------------------------------------------- props

  private propsAgainstWalls(chance: number, allowInteractive: boolean): void {
    for (const s of this.wallSegs) {
      if (this.rand() > chance) continue;
      const side = this.rand() < 0.5 ? -1 : 1;
      const off = s.thick / 2 + 0.6;
      const slide = (this.rand() - 0.5) * 1.6;
      const lx = s.x + (s.alongX ? slide : side * off);
      const lz = s.z + (s.alongX ? side * off : slide);
      if (lx < 0.7 || lz < 0.7 || lx > CHUNK - 0.7 || lz > CHUNK - 0.7) continue;
      if (!this.occupy(lx, lz)) continue;
      this.propCluster(lx, lz, s.alongX ? 0 : Math.PI / 2, allowInteractive, true);
    }
  }

  /** Grupo de objetos: caixote de madeira, pilha de papelão, container plástico ou tambor. */
  private propCluster(lx: number, lz: number, rotY: number, allowInteractive: boolean, occupied = false): void {
    if (!occupied && !this.occupy(lx, lz)) return;
    const x = this.ox + lx;
    const z = this.oz + lz;
    const r = this.rand();
    const interactive = allowInteractive && this.info.kind !== 'L0' && this.crates.length < 2 && this.rand() < 0.4;
    if (r < 0.35) {
      if (interactive) return this.interactiveCrate(x, z, rotY, 'wood');
      const s = 0.85 + this.rand() * 0.35;
      this.box('wood', s, s, s, x, s / 2, z, rotY + (this.rand() - 0.5) * 0.3);
      if (this.rand() < 0.4) {
        const s2 = s * (0.6 + this.rand() * 0.3);
        this.box('wood', s2, s2, s2, x + (this.rand() - 0.5) * 0.2, s + s2 / 2, z, rotY + this.rand(), false);
      }
    } else if (r < 0.65) {
      const n = 2 + Math.floor(this.rand() * 3);
      let y = 0;
      for (let k = 0; k < n; k++) {
        const w = 0.4 + this.rand() * 0.3;
        const hh = 0.3 + this.rand() * 0.3;
        const stack = k > 0 && this.rand() < 0.6;
        if (!stack) y = 0;
        const dx = stack ? (this.rand() - 0.5) * 0.15 : (this.rand() - 0.5) * 1.2;
        const dz = stack ? (this.rand() - 0.5) * 0.15 : (this.rand() - 0.5) * 0.6;
        this.box('cardboard', w, hh, w * 0.8, x + dx, y + hh / 2, z + dz, rotY + (this.rand() - 0.5) * 0.6, false);
        y += hh;
      }
      this.colliders.push(this.ctx.physics.addStaticBox({ x, y: 0.4, z }, { x: 0.6, y: 0.4, z: 0.45 }, rotY));
    } else if (r < 0.87) {
      if (interactive) return this.interactiveCrate(x, z, rotY, 'plastic');
      this.box('plastic', 1.2, 0.72, 0.8, x, 0.36, z, rotY);
      this.box('plastic', 1.26, 0.07, 0.86, x, 0.755, z, rotY, false);
    } else {
      this.batch.add('rustMetal', cylinderGeometry(0.3, 0.9, this.lib.tile('rustMetal'), 14), x, 0.45, z);
      this.colliders.push(this.ctx.physics.addStaticBox({ x, y: 0.45, z }, { x: 0.3, y: 0.45, z: 0.3 }));
    }
  }

  /** Caixote com tampa que pode ser aberto (E) e talvez tenha suprimentos. */
  private interactiveCrate(x: number, z: number, rotY: number, kind: 'wood' | 'plastic'): void {
    const id = `${this.info.cx},${this.info.cz},${this.crates.length}`;
    const lib = this.lib;
    const [w, hh, d] = kind === 'wood' ? [1.1, 0.8, 0.8] : [1.2, 0.72, 0.8];
    const key = kind === 'wood' ? 'wood' : 'plastic';
    const group = new THREE.Group();
    group.position.set(x, 0, z);
    group.rotation.y = rotY;
    const body = new THREE.Mesh(boxGeometry(w, hh, d, lib.tile(key)), lib.get(key));
    body.position.y = hh / 2;
    const pivot = new THREE.Group();
    pivot.position.set(0, hh, -d / 2);
    const lid = new THREE.Mesh(boxGeometry(w + 0.05, 0.07, d + 0.05, lib.tile(key)), lib.get(key));
    lid.position.set(0, 0.035, d / 2);
    pivot.add(lid);
    group.add(body, pivot);
    group.traverse((o) => {
      o.castShadow = true;
      o.receiveShadow = true;
    });
    const roll = hash3(this.info.cx * 31 + this.crates.length, this.info.cz, 61);
    const opened = this.ctx.isCrateOpened(id);
    const loot: Loot = opened ? null : roll < 0.45 ? 'water' : roll < 0.7 ? 'battery' : null;
    if (opened) pivot.rotation.x = -1.9;
    const collider = this.ctx.physics.addStaticBox({ x, y: hh / 2, z }, { x: w / 2, y: hh / 2, z: d / 2 }, rotY);
    this.colliders.push(collider);
    this.extra.push(group);
    this.crates.push({ id, group, lid: pivot, collider, loot, opened, anim: opened ? 1 : 0 });
  }

  /** Estante industrial com caixas de papelão. */
  private shelf(lx: number, lz: number, rotY: number, len = 5.5, depth = 1.1, frameKey = 'paintYellow', claim = true): void {
    if (claim && !this.occupy(lx, lz)) return;
    const x = this.ox + lx;
    const z = this.oz + lz;
    const height = Math.min(3.2, this.h - 0.3);
    const c = Math.cos(rotY);
    const s = Math.sin(rotY);
    const at = (u: number, v: number): [number, number] => [x + u * c + v * s, z - u * s + v * c];
    for (const u of [-len / 2, 0, len / 2]) for (const v of [-depth / 2, depth / 2]) {
      const [px, pz] = at(u, v);
      this.box(frameKey, 0.08, height, 0.08, px, height / 2, pz, rotY, false);
    }
    for (const y of [0.15, 1.2, 2.25]) {
      if (y > height - 0.2) continue;
      this.box('darkMetal', len, 0.05, depth, x, y, z, rotY, false);
      let u = -len / 2 + 0.4;
      while (u < len / 2 - 0.4) {
        const w = 0.4 + this.rand() * 0.5;
        if (this.rand() < 0.7) {
          const hh = 0.3 + this.rand() * 0.45;
          const [bx, bz] = at(u + w / 2, (this.rand() - 0.5) * 0.2);
          this.box('cardboard', w, hh, Math.min(0.7, depth - 0.1), bx, y + 0.025 + hh / 2, bz, rotY + (this.rand() - 0.5) * 0.15, false);
        }
        u += w + 0.1;
      }
    }
    this.colliders.push(this.ctx.physics.addStaticBox({ x, y: height / 2, z }, { x: len / 2, y: height / 2, z: depth / 2 }, rotY));
  }

  /** Escada de concreto com guarda-corpo que termina no nada. */
  private stairs(lx: number, lz: number, rotY = 0): void {
    if (!this.occupy(lx, lz)) return;
    this.occupy(lx, lz - 4);
    const rise = 0.19;
    // Topo da escada + altura dos olhos precisa caber abaixo do teto
    const steps = Math.min(12, Math.floor((this.h - 2.05) / rise));
    const run = 0.3;
    const width = 1.3;
    const c = Math.cos(rotY);
    const s = Math.sin(rotY);
    const at = (u: number, v: number): [number, number] => [this.ox + lx + u * c + v * s, this.oz + lz - u * s + v * c];
    for (let k = 0; k < steps; k++) {
      const hh = (k + 1) * rise;
      const [px, pz] = at(0, -k * run);
      this.box('concreteWall', width, hh, run, px, hh / 2, pz, rotY);
    }
    const top = steps * rise;
    const [lxp, lzp] = at(0, -steps * run - 0.55);
    this.box('concreteWall', width, top, 1.1, lxp, top / 2, lzp, rotY);
    // guarda-corpo: postes + corrimão inclinado
    const slope = Math.atan2(top, steps * run);
    const railLen = Math.hypot(top, steps * run);
    for (const side of [-1, 1]) {
      for (let k = 0; k <= steps; k += 4) {
        const [px, pz] = at(side * (width / 2 - 0.05), -k * run);
        const base = Math.max(rise, k * rise);
        this.box('darkMetal', 0.05, 0.95, 0.05, px, base + 0.47, pz, rotY, false);
      }
      const [rx, rz] = at(side * (width / 2 - 0.05), -(steps * run) / 2);
      this.batch.add('darkMetal', boxGeometry(0.05, 0.05, railLen, 1), rx, top / 2 + 0.95, rz, rotY, slope);
    }
  }

  // ---------------------------------------------------------------- água, neblina, luz

  private puddlesPass(): void {
    const { info } = this;
    let count = 0;
    if (info.kind === 'L0') count = info.t > 0.3 ? Math.floor(this.rand() * 3 * info.t) : 0;
    else count = 2 + Math.floor(this.rand() * (info.kind === 'PARKING' || isL2(info.kind) ? 5 : 3));
    for (let k = 0; k < count; k++) {
      const cell = Math.floor(this.rand() * N * N);
      if (this.occ[cell]) continue;
      const lx = (cell % N) * CELL + 2 + (this.rand() - 0.5) * 1.5;
      const lz = Math.floor(cell / N) * CELL + 2 + (this.rand() - 0.5) * 1.5;
      const r = 0.7 + this.rand() * 1.4;
      this.batch.add('puddle', puddleGeometry(r, this.rand), this.ox + lx, 0.008, this.oz + lz, this.rand() * Math.PI);
      this.puddles.push({ x: this.ox + lx, z: this.oz + lz, r: r * 0.85 });
    }
  }

  private groundFog(group: THREE.Group): void {
    const geo = new THREE.PlaneGeometry(CHUNK, CHUNK);
    geo.rotateX(-Math.PI / 2);
    // No Level 2 é vapor: camadas até perto do teto
    const layers = isL2(this.info.kind) ? GROUND_FOG_LAYERS_L2 : GROUND_FOG_LAYERS;
    for (const y of layers) {
      const m = new THREE.Mesh(geo, this.ctx.fogMaterial);
      m.position.set(this.ox + 16, y, this.oz + 16);
      m.renderOrder = 2;
      m.frustumCulled = true;
      group.add(m);
    }
  }

  private makeFixtures(group: THREE.Group): Fixture[] {
    const { info } = this;
    const fixtures: Fixture[] = [];
    const base = info.t <= 1 ? WARM.clone().lerp(COLD, info.t) : COLD.clone().lerp(SICK, Math.min(1, info.t - 1));
    const l2 = isL2(info.kind);
    const brokenP = info.kind === 'L0' ? 0.06 : l2 ? 0.38 : 0.13 + this.narrow * 0.15;
    const deadP = info.kind === 'L0' ? 0.015 : l2 ? (info.fog ? 0.45 : 0.22) : info.fog ? 0.22 : 0.1;
    const geos: Record<FixtureStyle, THREE.BufferGeometry> = {
      panel: this.ctx.panelGeometry,
      tube: this.ctx.tubeGeometry,
      bulb: this.ctx.bulbGeometry,
    };
    for (const style of ['panel', 'tube', 'bulb'] as const) {
      const panel = style !== 'tube';
      const specs = this.fixtureSpecs.filter((s) => s.style === style);
      if (!specs.length) continue;
      const mesh = new THREE.InstancedMesh(geos[style], this.ctx.fixtureMaterial, specs.length);
      const m = new THREE.Matrix4();
      const q = new THREE.Quaternion();
      const up = new THREE.Vector3(0, 1, 0);
      const one = new THREE.Vector3(1, 1, 1);
      specs.forEach((s, i) => {
        q.setFromAxisAngle(up, s.rotY);
        m.compose(new THREE.Vector3(s.x, s.y, s.z), q, one);
        mesh.setMatrixAt(i, m);
        const color = s.color ?? base;
        mesh.setColorAt(i, color);
        if (style === 'bulb') this.batch.add('oilyMetal', new THREE.CylinderGeometry(0.05, 0.05, 0.12, 8), s.x, s.y + 0.1, s.z);
        // Carcaça metálica acima do tubo
        if (!panel) {
          const [w, d] = Math.abs(Math.sin(s.rotY)) > 0.5 ? [1.5, 0.32] : [0.32, 1.5];
          this.batch.add('darkMetal', boxGeometry(w, 0.08, d, 1), s.x, s.y + 0.07, s.z);
        }
        const r = hash3(Math.round(s.x * 7), Math.round(s.z * 7), 71);
        fixtures.push({
          pos: new THREE.Vector3(s.x, s.y, s.z),
          color,
          brightness: s.brightness,
          broken: r < brokenP,
          dead: r > 1 - deadP,
          phase: hash3(Math.round(s.x * 3), Math.round(s.z * 3), 72) * 100,
          mesh,
          index: i,
          power: 1,
          written: -1,
        });
      });
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
      mesh.frustumCulled = false;
      group.add(mesh);
    }
    // As carcaças entraram no batch depois do build: monta um segundo lote só com elas
    const housings = this.batch.build((k) => this.lib.get(k), false);
    group.add(housings);
    for (const f of fixtures) this.ctx.lights.add(f);
    return fixtures;
  }
}

function setAt<T>(grid: T[][], i: number, j: number, v: T): void {
  const row = grid[i];
  if (row && j >= 0 && j < row.length) row[j] = v;
}

/** Regra da borda compartilhada entre dois chunks (só o dono — oeste/sul — constrói). */
function boundarySeg(a: ChunkKind, b: ChunkKind, gLine: number, gSeg: number, salt: number): Seg {
  const h = hash3(gLine, gSeg, salt);
  const forced = mod(gSeg, N) === 2 || mod(gSeg, N) === 5;
  if (isL2(a) || isL2(b)) return forced || h < 0.25 ? Seg.None : Seg.Wall;
  if (a === 'ROOMS' || b === 'ROOMS') return forced || h < 0.12 ? Seg.Door : Seg.Wall;
  if (a === 'CORRIDORS' || b === 'CORRIDORS') return forced || h < 0.3 ? Seg.None : Seg.Wall;
  if (a === 'L0' || b === 'L0') return h < 0.28 ? Seg.Wall : Seg.None;
  return Seg.None;
}
