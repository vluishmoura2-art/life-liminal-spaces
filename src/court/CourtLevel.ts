import * as THREE from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';
import type { Physics } from '@/physics/Physics';
import type { MaterialLibrary } from '@/world/materials';
import type { Fixture, LightSystem } from '@/world/LightSystem';
import { MeshBatch, boxGeometry, cylinderGeometry, flatGeometry, puddleGeometry } from '@/world/geometry';
import { hash3, mulberry32 } from '@/world/rng';
import { COURT_FIXTURE, SKYLIGHT_PANELS, WINDOWS, WINDOW_ATLAS_CELLS, WINDOW_TYPES } from './courtMaterials';

/** Meia largura (x) e meia profundidade (z) do pátio aberto (m). */
export const CX = 20;
export const CZ = 30;
/** Espessura da fachada, térreo (faixa com aberturas), altura de cada andar e número de andares. */
const FT = 0.4;
const GF = 3.4;
const STORY = 3.2;
const FLOORS = 15;
/** Topo das paredes / altura da claraboia. */
export const TOP = GF + (FLOORS - 1) * STORY;
/** Pé-direito dos corredores e quartos do térreo. */
const CEIL = 3.2;
const CW = 2.6;
const WT = 0.3;
const ROOM = 4;
const HOTEL_D = 5;
// Leste/oeste: fachada | corredor | parede | quartos | parede externa
const EC0 = CX + FT;
const EC1 = EC0 + CW;
const ER0 = EC1 + WT;
const ER1 = ER0 + ROOM;
const EXT_X = ER1 + WT;
// Norte/sul: fachada | quartos de hotel (janela para o pátio) | parede | corredor | parede externa
const NH0 = CZ + FT;
const NH1 = NH0 + HOTEL_D;
const NC0 = NH1 + WT;
const NC1 = NC0 + CW;
const EXT_Z = NC1 + WT;
/** Linhas centrais do anel de corredores. */
export const RING_X = (EC0 + EC1) / 2;
export const RING_Z = (NC0 + NC1) / 2;
/** Marquise (laje do 1º andar) sobre as laterais leste/oeste do pátio, sustentada por pilastras. */
const CANOPY = 2.6;
const PILLAR_X = CX - 2.2;
const PILLAR_ZS = [-25, -15, -5, 5, 15, 25];
/** Vãos do térreo nas fachadas leste/oeste (a cada 6 m) e quais são portas corta-fogo. */
const SLOT_ZS = [-27, -21, -15, -9, -3, 3, 9, 15, 21, 27];
export const FIRE_DOORS: readonly { x: number; z: number; side: 1 | -1 }[] = [
  { x: CX, z: -21, side: 1 },
  { x: CX, z: 9, side: 1 },
  { x: -CX, z: -9, side: -1 },
  { x: -CX, z: 21, side: -1 },
];
/** Porta de vidro fosco (chegada do Level 37) no vão noroeste. */
const FROSTED_Z = 27;
/** Elevador de carga (chegada do Level 1): quarto oeste em z -6..0. */
const ELEVATOR_Z = -3;
/** Sala de manutenção (chegada do Level 2): quarto leste em z 12..18. */
const MAINT_Z = 15;
/** Escada de emergência (saída): quarto leste em z -24..-18. */
const STAIR_Z = -21;
/** Quarto de hotel de chegada (Level 94): norte, x 0..4. */
const HOTEL_ROOM_X = 0;
/** Porta de metal pesada (chegada do Level 0): fachada sul. */
const HEAVY_DOOR_X = 8;

export type CourtEntry = 0 | 1 | 2 | '!' | 37 | 94 | 'menu';

/** Janela da fachada (andares 2..15) ou do térreo, onde um Window pode aparecer. */
export interface WindowSpot {
  readonly pos: THREE.Vector3;
  /** Normal apontando para o pátio. */
  readonly normal: THREE.Vector3;
  readonly rotY: number;
  readonly floor: number;
  readonly lit: boolean;
  /** Térreo: figura atrás do vidro de um corredor ou quarto (some quando o jogador chega perto). */
  readonly ground: boolean;
}

interface FixtureSpec {
  pos: THREE.Vector3;
  scale: THREE.Vector3;
  rotY: number;
  color: THREE.Color;
  brightness: number;
  broken: boolean;
  dead: boolean;
}

const UNIT_BOX = new THREE.BoxGeometry(1, 1, 1);
const SICK_TUBE = new THREE.Color(0.86, 0.96, 0.9);
const COLD = new THREE.Color(0.72, 0.84, 1.0);
const WARM = new THREE.Color(1.0, 0.78, 0.5);
const BULB = new THREE.Color(1.0, 0.55, 0.2);

/** Abertura numa parede: centro e largura ao longo dela, alturas de base e topo. */
interface Opening {
  c: number;
  w: number;
  y0: number;
  y1: number;
}

/**
 * Level 188 — "The Courtyard of Windows". Um pátio interno fechado por quatro fachadas brutalistas de
 * 15 andares, centenas de janelas, claraboia metálica no topo. No térreo, um anel de corredores de hotel
 * com quartos vazios. Nível estático (gerado uma vez por entrada): poucas malhas grandes mescladas
 * por material, as janelas todas numa só draw call.
 */
export class CourtLevel {
  readonly group = new THREE.Group();
  private readonly colliders: RAPIER.Collider[] = [];
  private readonly fixtures: Fixture[] = [];
  private readonly batch = new MeshBatch();
  private readonly glass = new MeshBatch();
  private readonly fixtureSpecs: FixtureSpec[] = [];
  private readonly rand: () => number;
  /** Todas as janelas onde um Window pode surgir. */
  readonly spots: WindowSpot[] = [];
  /** Janelas acesas sem ninguém (para as luzes pulsantes). */
  readonly pulseSpots: WindowSpot[] = [];
  /** Cantos escuros (atrás das pilastras, corredores, quartos) onde Smilers podem surgir. */
  readonly smilerSpots: THREE.Vector3[] = [];
  readonly puddles: { x: number; z: number; r: number }[] = [];
  /** Porta da escada de emergência (saída para o Level 1/2). */
  readonly exitColliders = new Set<number>();

  constructor(
    private readonly scene: THREE.Scene,
    private readonly physics: Physics,
    private readonly lights: LightSystem,
    private readonly lib: MaterialLibrary,
    readonly entry: CourtEntry,
  ) {
    this.rand = mulberry32(188_188);
    this.floorsAndCeilings();
    this.facades();
    this.courtyard();
    this.corridorsAndRooms();
    this.specialRooms();
    this.arrivalProps();
    this.skylight();

    const opaque = this.batch.build((k) => this.lib.get(k));
    opaque.name = 'level188 opaque';
    this.group.add(opaque);
    this.group.add(this.glass.build((k) => this.lib.get(k), false));
    this.group.add(this.buildWindows());
    this.group.add(this.makeFixtures());
    scene.add(this.group);
    for (const f of this.fixtures) lights.add(f);
    physics.refreshQueries();
  }

  // ---------------------------------------------------------------- chegada e câmera do menu

  spawn(): { x: number; y: number; z: number; yaw: number } {
    const face = (x: number, z: number, tx: number, tz: number) => Math.atan2(-(tx - x), -(tz - z));
    switch (this.entry) {
      case 0:
        return { x: HEAVY_DOOR_X, y: 0.02, z: -CZ + 1.6, yaw: Math.PI };
      case 1:
        return { x: -EXT_X + 2.0, y: 0.08, z: ELEVATOR_Z, yaw: -Math.PI / 2 };
      case 2:
        return { x: RING_X + 0.2, y: 0.02, z: MAINT_Z - 0.8, yaw: 0 };
      case 94:
        return { x: HOTEL_ROOM_X + 2, y: 0.02, z: NH0 + 3.0, yaw: 0 };
      case 37:
        return { x: -CX + 3.2, y: 0.02, z: FROSTED_Z - 0.4, yaw: face(-CX + 3.2, FROSTED_Z - 0.4, 0, 0) };
      case '!':
        return { x: 0, y: 2.4, z: 0, yaw: Math.PI };
      default:
        return { x: 0, y: 0.02, z: -22, yaw: Math.PI };
    }
  }

  feedSpot(): { x: number; z: number; h: number; yaw: number; pitch: number } {
    return { x: -CX + 1.2, z: -CZ + 1.2, h: 9.5, yaw: Math.atan2(-(CX - 1.2), -(CZ - 1.2)), pitch: 0.12 };
  }

  /** 0 = pátio aberto, 1 = dentro dos corredores/quartos (transição de ~1 m na fachada). */
  indoorsAt(x: number, z: number): number {
    const ox = Math.abs(x) - CX;
    const oz = Math.abs(z) - CZ;
    return THREE.MathUtils.smoothstep(Math.max(ox, oz), -0.6, 0.6);
  }

  /**
   * Quarto fechado sem luz própria (atrás das paredes dos corredores): a luz das fluorescentes do
   * corredor não entra, mesmo que estejam a poucos metros.
   */
  darkRoomAt(x: number, z: number): boolean {
    const ax = Math.abs(x);
    const az = Math.abs(z);
    if (ax > ER0 && az < CZ + WT) {
      // quartos leste/oeste, exceto elevador, manutenção e escada
      if (x < 0 && Math.abs(z - ELEVATOR_Z) < 3) return false;
      if (x > 0 && (Math.abs(z - MAINT_Z) < 3 || Math.abs(z - STAIR_Z) < 3)) return false;
      return true;
    }
    if (az > NH0 && az < NH1 && ax < CX) return !(z > 0 && x > HOTEL_ROOM_X && x < HOTEL_ROOM_X + ROOM);
    return false;
  }

  /** Luz "ambiente" da claraboia no ponto (o pátio aberto é claro demais para um Smiler). */
  ambientAt(x: number, z: number): number {
    if (this.indoorsAt(x, z) > 0.5) return 0;
    if (Math.abs(x) > CX - CANOPY) return 0.03; // sob a marquise, atrás das pilastras
    return 0.4;
  }

  surfaceAt(x: number, z: number): 'carpet' | 'concrete' | 'wet' | 'metal' {
    if (this.indoorsAt(x, z) > 0.5) {
      if (x < -ER0 && Math.abs(z - ELEVATOR_Z) < 1.3) return 'metal';
      return 'carpet';
    }
    for (const p of this.puddles) if ((p.x - x) ** 2 + (p.z - z) ** 2 < p.r * p.r * 0.7) return 'wet';
    return 'concrete';
  }

  /** Ponto do anel de corredores mais próximo de uma porta corta-fogo (lado de dentro e de fora). */
  doorPoints(i: number): { inside: THREE.Vector3; outside: THREE.Vector3 } | null {
    const d = FIRE_DOORS[i];
    if (!d) return null;
    return { inside: new THREE.Vector3(d.side * RING_X, 0, d.z), outside: new THREE.Vector3(d.side * (CX - 1.0), 0, d.z) };
  }

  dispose(): void {
    this.scene.remove(this.group);
    this.group.traverse((o) => {
      if (o instanceof THREE.Mesh && o.geometry !== UNIT_BOX) o.geometry.dispose();
    });
    this.physics.removeColliders(this.colliders);
    this.lights.remove(this.fixtures);
  }

  // ---------------------------------------------------------------- helpers

  private box(k: string, w: number, h: number, d: number, x: number, y: number, z: number, collide = true, rotY = 0, target = this.batch): RAPIER.Collider | null {
    target.add(k, boxGeometry(w, h, d, this.lib.tile(k)), x, y, z, rotY);
    if (!collide) return null;
    const c = this.physics.addStaticBox({ x, y, z }, { x: w / 2, y: h / 2, z: d / 2 }, rotY);
    this.colliders.push(c);
    return c;
  }

  /** Caixa entre cantos e alturas (mundo). */
  private block(k: string, x0: number, z0: number, x1: number, z1: number, y0: number, y1: number, collide = true, target = this.batch): RAPIER.Collider | null {
    const ax = Math.min(x0, x1);
    const bx = Math.max(x0, x1);
    const az = Math.min(z0, z1);
    const bz = Math.max(z0, z1);
    if (bx - ax < 0.005 || bz - az < 0.005 || y1 - y0 < 0.005) return null;
    return this.box(k, bx - ax, y1 - y0, bz - az, (ax + bx) / 2, (y0 + y1) / 2, (az + bz) / 2, collide, 0, target);
  }

  private flat(k: string, x0: number, z0: number, x1: number, z1: number, y: number, up: boolean): void {
    this.batch.add(k, flatGeometry(x1 - x0, z1 - z0, this.lib.tile(k), up), (x0 + x1) / 2, y, (z0 + z1) / 2);
  }

  /**
   * Parede com aberturas. `alongZ`: a parede corre em z (fixa entre f0..f1 em x); senão corre em x.
   * Devolve nada: cria os pedaços sólidos em volta de cada abertura.
   */
  private wall(k: string, alongZ: boolean, f0: number, f1: number, a0: number, a1: number, h: number, ops: Opening[]): void {
    const piece = (s0: number, s1: number, y0: number, y1: number) => {
      if (s1 - s0 < 0.01 || y1 - y0 < 0.01) return;
      if (alongZ) this.block(k, f0, s0, f1, s1, y0, y1);
      else this.block(k, s0, f0, s1, f1, y0, y1);
    };
    let cur = a0;
    for (const o of [...ops].sort((p, q) => p.c - q.c)) {
      const s0 = o.c - o.w / 2;
      const s1 = o.c + o.w / 2;
      piece(cur, s0, 0, h);
      piece(s0, s1, 0, o.y0);
      piece(s0, s1, o.y1, h);
      cur = s1;
    }
    piece(cur, a1, 0, h);
  }

  private fixture(x: number, y: number, z: number, sx: number, sy: number, sz: number, rotY: number, color: THREE.Color, brightness: number, broken = false, dead = false): void {
    this.fixtureSpecs.push({ pos: new THREE.Vector3(x, y, z), scale: new THREE.Vector3(sx, sy, sz), rotY, color, brightness, broken, dead });
  }

  private makeFixtures(): THREE.Object3D {
    const n = this.fixtureSpecs.length;
    const mesh = new THREE.InstancedMesh(UNIT_BOX, COURT_FIXTURE, Math.max(1, n));
    mesh.frustumCulled = false;
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    this.fixtureSpecs.forEach((f, i) => {
      mesh.setMatrixAt(i, m.compose(f.pos, q.setFromAxisAngle(up, f.rotY), f.scale));
      mesh.setColorAt(i, f.color);
      this.fixtures.push({ pos: f.pos, color: f.color, brightness: f.brightness, broken: f.broken, dead: f.dead, phase: hash3(i, 188, 7) * 100, mesh, index: i, power: 1, written: -1 });
    });
    mesh.instanceMatrix.needsUpdate = true;
    return mesh;
  }

  // ---------------------------------------------------------------- piso, teto, chão

  private floorsAndCeilings(): void {
    // um só collider de chão cobrindo tudo
    this.colliders.push(this.physics.addStaticBox({ x: 0, y: -0.5, z: 0 }, { x: EXT_X + 1, y: 0.5, z: EXT_Z + 1 }));
    this.flat('cWetConcrete', -CX, -CZ, CX, CZ, 0, true);
    for (const s of [-1, 1]) {
      // corredores leste/oeste e quartos
      const cx0 = s > 0 ? EC0 : -EC1;
      const cx1 = s > 0 ? EC1 : -EC0;
      this.flat('cCarpet', cx0, -NC1, cx1, NC1, 0.004, true);
      this.flat('ceilingTile', cx0, -NC1, cx1, NC1, CEIL, false);
      const rx0 = s > 0 ? ER0 : -ER1;
      const rx1 = s > 0 ? ER1 : -ER0;
      this.flat('cCarpet', rx0, -CZ - WT, rx1, CZ + WT, 0.004, true);
      this.flat('ceilingTile', rx0, -CZ - WT, rx1, CZ + WT, CEIL, false);
      // quartos de hotel e corredores norte/sul
      const hz0 = s > 0 ? NH0 : -NH1;
      const hz1 = s > 0 ? NH1 : -NH0;
      this.flat('cCarpet', -CX, hz0, CX, hz1, 0.004, true);
      this.flat('ceilingTile', -CX, hz0, CX, hz1, CEIL, false);
      const nz0 = s > 0 ? NC0 : -NC1;
      const nz1 = s > 0 ? NC1 : -NC0;
      this.flat('cCarpet', -EC0, nz0, EC0, nz1, 0.004, true);
      this.flat('ceilingTile', -EC0, nz0, EC0, nz1, CEIL, false);
      // faixa da fachada no térreo e a parede lateral do bloco de hotel (sem chão visível)
      this.flat('cDarkConcrete', s > 0 ? CX : -EC0, -NC0, s > 0 ? EC0 : -CX, NC0, 0.002, true);
    }
  }

  // ---------------------------------------------------------------- fachadas

  private facades(): void {
    // Andares 2..15: blocos sólidos (com collider, para a linha de visão das janelas)
    for (const s of [-1, 1]) {
      this.block('cFacade', s * CX, -CZ - FT, s * (CX + FT), CZ + FT, GF, TOP);
      this.block('cFacade', -CX, s * CZ, CX, s * (CZ + FT), GF, TOP);
    }
    // Lajes de cada andar (frisos) e nervuras verticais: o brutalismo em ritmo
    for (let k = 0; k < FLOORS; k++) {
      const y = GF + k * STORY;
      for (const s of [-1, 1]) {
        this.block('cDarkConcrete', s * (CX - 0.22), -CZ, s * CX, CZ, y - 0.12, y + 0.12, false);
        this.block('cDarkConcrete', -CX, s * (CZ - 0.22), CX, s * CZ, y - 0.12, y + 0.12, false);
      }
    }
    for (const s of [-1, 1]) {
      for (let z = -CZ + 1.5; z <= CZ - 1.4; z += 3) this.block('cFacade', s * (CX - 0.3), z - 0.18, s * CX, z + 0.18, GF, TOP, false);
      for (let x = -CX + 0.5; x <= CX - 0.4; x += 3) this.block('cFacade', x - 0.18, s * (CZ - 0.3), x + 0.18, s * CZ, GF, TOP, false);
    }

    // Térreo leste/oeste: janelas de vidro para o corredor e as portas corta-fogo
    for (const s of [-1, 1] as const) {
      const ops: Opening[] = [];
      for (const z of SLOT_ZS) {
        const door = FIRE_DOORS.some((d) => d.side === s && d.z === z);
        if (door) ops.push({ c: z, w: 1.3, y0: 0, y1: 2.3 });
        else ops.push({ c: z, w: 2.2, y0: 0.9, y1: 2.6 });
      }
      const f0 = s > 0 ? CX : -EC0;
      const f1 = s > 0 ? EC0 : -CX;
      this.wall('cFacade', true, f0, f1, -CZ - FT, CZ + FT, GF, ops);
      // parede lateral do bloco de hotel (continua a linha da fachada até o corredor norte/sul)
      for (const t of [-1, 1]) this.block('cHotelWall', f0, t * (CZ + FT), f1, t * NC0, 0, CEIL);
      for (const z of SLOT_ZS) {
        const door = FIRE_DOORS.find((d) => d.side === s && d.z === z);
        if (door) {
          this.fireDoor(s, z);
          continue;
        }
        const frosted = s < 0 && z === FROSTED_Z;
        const cx = s * (CX + FT / 2);
        this.block(frosted ? 'cFrosted' : 'cGlass', cx - 0.03, z - 1.1, cx + 0.03, z + 1.1, 0.9, 2.6, true, this.glass);
        this.block('cDarkConcrete', s * (CX - 0.12), z - 1.2, s * CX, z + 1.2, 0.78, 0.9, false);
        if (frosted) this.frostedDoorDressing(s, z);
        else this.spots.push(this.groundSpot(s * (EC0 + 0.7), 1.0, z, s > 0 ? -Math.PI / 2 : Math.PI / 2));
      }
    }

    // Térreo norte/sul: uma janela por quarto de hotel
    for (const s of [-1, 1] as const) {
      const ops: Opening[] = [];
      for (let i = 0; i < 10; i++) ops.push({ c: -CX + 2 + i * 4, w: 2.0, y0: 0.8, y1: 2.4 });
      this.wall('cFacade', false, s > 0 ? CZ : -NH0, s > 0 ? NH0 : -CZ, -CX, CX, GF, ops);
      for (const o of ops) {
        const cz = s * (CZ + FT / 2);
        this.block('cGlass', o.c - 1.0, cz - 0.03, o.c + 1.0, cz + 0.03, 0.8, 2.4, true, this.glass);
        this.block('cDarkConcrete', o.c - 1.1, s * (CZ - 0.12), o.c + 1.1, s * CZ, 0.68, 0.8, false);
        const arrivalRoom = s > 0 && o.c === HOTEL_ROOM_X + 2;
        if (!arrivalRoom) this.spots.push(this.groundSpot(o.c, 1.0, s * (NH0 + 0.8), s > 0 ? Math.PI : 0));
      }
    }
  }

  private groundSpot(x: number, y: number, z: number, rotY: number): WindowSpot {
    return { pos: new THREE.Vector3(x, y + 0.85, z), normal: new THREE.Vector3(Math.sin(rotY), 0, Math.cos(rotY)), rotY, floor: 1, lit: false, ground: true };
  }

  private fireDoor(s: 1 | -1, z: number): void {
    // folha aberta, encostada na parede de dentro do corredor
    const x = s * (EC0 + 0.04);
    this.block('emergencyDoor', x - 0.03, z + 0.7, x + 0.03, z + 1.95, 0, 2.25, false);
    // batentes e a luminária fria em cima, do lado do pátio
    for (const dz of [-0.7, 0.7]) this.block('darkMetal', s * CX - 0.06, z + dz - 0.05, s * CX + 0.06, z + dz + 0.05, 0, 2.35, false);
    this.block('darkMetal', s * (CX - 0.18), z - 0.25, s * CX, z + 0.25, 2.75, 2.85, false);
    this.fixture(s * (CX - 0.12), 2.72, z, 0.12, 0.04, 0.4, 0, COLD, 5);
  }

  // ---------------------------------------------------------------- pátio

  private courtyard(): void {
    const { rand } = this;
    // marquise de concreto e pilastras nas laterais leste/oeste
    for (const s of [-1, 1]) {
      this.block('cDarkConcrete', s * (CX - CANOPY), -CZ, s * CX, CZ, GF - 0.32, GF, false);
      this.block('cDarkConcrete', s * (CX - CANOPY), -CZ, s * (CX - CANOPY + 0.2), CZ, GF - 0.62, GF - 0.32, false);
      for (const z of PILLAR_ZS) {
        this.box('cFacade', 0.7, GF - 0.32, 0.7, s * PILLAR_X, (GF - 0.32) / 2, z);
        // o canto escuro atrás da pilastra, colado na fachada
        this.smilerSpots.push(new THREE.Vector3(s * (CX - 0.9), 0, z + (rand() < 0.5 ? -0.9 : 0.9)));
      }
    }
    // ralos enferrujados
    const drains: [number, number][] = [
      [0, 0],
      [-9, -14],
      [9, 14],
      [-9, 16],
      [9, -16],
      [0, -24],
      [0, 24],
    ];
    for (const [x, z] of drains) {
      this.block('rustMetal', x - 0.35, z - 0.35, x + 0.35, z + 0.35, 0.0, 0.015, false);
      for (let k = -2; k <= 2; k++) this.block('darkMetal', x - 0.3, z + k * 0.12 - 0.02, x + 0.3, z + k * 0.12 + 0.02, 0.0, 0.02, false);
      this.puddle(x + (rand() - 0.5) * 1.2, z + (rand() - 0.5) * 1.2, 0.9 + rand() * 1.0);
    }
    // poças rasas espalhadas (refletem as janelas acesas e a claraboia)
    for (let k = 0; k < 14; k++) {
      const x = (rand() * 2 - 1) * (CX - 3.5);
      const z = (rand() * 2 - 1) * (CZ - 2);
      this.puddle(x, z, 0.5 + rand() * 1.7);
    }
    // faixas escuras de umidade escorrendo da base das fachadas
    for (const s of [-1, 1]) {
      for (let k = 0; k < 8; k++) {
        const z = (rand() * 2 - 1) * (CZ - 1);
        this.block('cDarkConcrete', s * (CX - 0.02), z - 0.3 - rand(), s * CX, z + 0.3, 0, 0.4 + rand() * 1.5, false);
      }
    }
  }

  private puddle(x: number, z: number, r: number): void {
    this.batch.add('courtPuddle', puddleGeometry(r, this.rand), x, 0.012, z, this.rand() * 3);
    this.puddles.push({ x, z, r });
  }

  /** Claraboia metálica fosca: painéis emissivos frios e a grade de vigas. */
  private skylight(): void {
    const geo = flatGeometry(CX * 2, CZ * 2, 6, false);
    const panels = new THREE.Mesh(geo, SKYLIGHT_PANELS);
    panels.position.set(0, TOP - 0.05, 0);
    panels.matrixAutoUpdate = false;
    panels.updateMatrix();
    this.group.add(panels);
    for (let x = -CX; x <= CX + 0.01; x += 6.67) this.block('darkMetal', x - 0.15, -CZ, x + 0.15, CZ, TOP - 0.9, TOP - 0.05, false);
    for (let z = -CZ; z <= CZ + 0.01; z += 6) this.block('darkMetal', -CX, z - 0.15, CX, z + 0.15, TOP - 0.7, TOP - 0.05, false);
  }

  // ---------------------------------------------------------------- corredores e quartos

  private corridorsAndRooms(): void {
    const { rand } = this;
    for (const s of [-1, 1] as const) {
      // parede externa do corredor leste/oeste, com portas para os quartos
      const doors: Opening[] = [];
      for (let i = 0; i < 10; i++) {
        const zc = -CZ + 3 + i * 6;
        const special = (s < 0 && zc === ELEVATOR_Z) ? 2.0 : 0.95;
        doors.push({ c: zc + (special > 1 ? 0 : 1.6), w: special, y0: 0, y1: special > 1 ? 2.4 : 2.15 });
      }
      this.wall('cHotelWall', true, s > 0 ? EC1 : -ER0, s > 0 ? ER0 : -EC1, -NC1, NC1, CEIL, doors);
      // quartos: divisórias, paredes do fim e parede externa
      for (let i = 1; i < 10; i++) {
        const z = -CZ + i * 6;
        this.block('cHotelWall', s * ER0, z - 0.08, s * ER1, z + 0.08, 0, CEIL);
      }
      for (const t of [-1, 1]) this.block('cHotelWall', s * ER0, t * CZ, s * ER1, t * (CZ + WT), 0, CEIL);
      this.block('cHotelWall', s * ER1, -CZ - WT, s * EXT_X, CZ + WT, 0, CEIL);
      // quartos vazios e escuros: onde os Smilers esperam
      for (let i = 0; i < 10; i++) {
        const zc = -CZ + 3 + i * 6;
        const special = (s < 0 && zc === ELEVATOR_Z) || (s > 0 && (zc === MAINT_Z || zc === STAIR_Z));
        if (!special) this.smilerSpots.push(new THREE.Vector3(s * (ER0 + ROOM / 2), 0, zc - 1.2));
        if (rand() < 0.35) this.block('wood', s * (ER1 - 0.5), zc - 1.8, s * (ER1 - 0.05), zc - 0.6, 0, 1.9); // guarda-roupa largado
      }

      // norte/sul: parede dos fundos dos quartos de hotel (portas para o corredor) e parede externa
      const back: Opening[] = [];
      for (let i = 0; i < 10; i++) back.push({ c: -CX + 3.2 + i * 4, w: 0.9, y0: 0, y1: 2.15 });
      this.wall('cHotelWall', false, s > 0 ? NH1 : -NC0, s > 0 ? NC0 : -NH1, -CX, CX, CEIL, back);
      this.block('cHotelWall', -EC1 - WT, s * NC1, EC1 + WT, s * EXT_Z, 0, CEIL);
      for (let i = 1; i < 10; i++) {
        const x = -CX + i * 4;
        this.block('cHotelWall', x - 0.08, s * NH0, x + 0.08, s * NH1, 0, CEIL);
      }
      for (let i = 0; i < 10; i++) {
        const x0 = -CX + i * 4;
        if (s > 0 && x0 === HOTEL_ROOM_X) continue;
        if (rand() < 0.45) this.hotelFurniture(x0, s, false);
        if (rand() < 0.5) this.smilerSpots.push(new THREE.Vector3(x0 + 0.9, 0, s * (NH1 - 0.9)));
      }

      // luminárias tubulares dos corredores: muitas queimadas ou piscando (trechos de breu)
      // trechos inteiros sem luz: o corredor sul e a metade norte do corredor oeste
      for (let z = -NC1 + 2; z <= NC1 - 1.5; z += 4.5) {
        const r = rand();
        const dead = r < 0.22 || (s < 0 && z > 8);
        this.fixture(s * RING_X, CEIL - 0.04, z, 0.16, 0.05, 1.25, 0, SICK_TUBE, 7, !dead && r < 0.45, dead);
        if (dead) this.smilerSpots.push(new THREE.Vector3(s * RING_X, 0, z));
      }
      for (let x = -EC0 + 2.5; x <= EC0 - 2.5; x += 4.5) {
        const r = rand();
        const dead = r < 0.22 || s < 0;
        this.fixture(x, CEIL - 0.04, s * RING_Z, 1.25, 0.05, 0.16, 0, SICK_TUBE, 7, !dead && r < 0.45, dead);
        if (dead) this.smilerSpots.push(new THREE.Vector3(x, 0, s * RING_Z));
      }
      // rodapé escuro nos corredores
      this.block('cDarkConcrete', s * EC0, -NC1, s * (EC0 + 0.02), NC1, 0, 0.12, false);
    }
  }

  /** Cama, criado-mudo, guarda-roupa e (opcional) abajur num quarto de hotel norte/sul. */
  private hotelFurniture(x0: number, s: 1 | -1, lamp: boolean): void {
    const z = (v: number) => s * (NH0 + v);
    this.block('cBedding', x0 + 0.25, z(1.6), x0 + 1.85, z(3.7), 0, 0.55);
    this.block('wood', x0 + 0.2, z(3.7), x0 + 1.9, z(3.82), 0, 1.15, false);
    this.block('wood', x0 + 2.0, z(3.3), x0 + 2.5, z(3.8), 0, 0.55);
    this.block('wood', x0 + 2.9, z(1.2), x0 + 3.85, z(1.8), 0, 2.0);
    // quadro torto na parede
    this.box('cDarkConcrete', 0.8, 0.55, 0.03, x0 + 1.05, 1.6, z(HOTEL_D - 0.06), false, 0.04);
    if (lamp) {
      this.box('cWarmLight', 0.22, 0.26, 0.22, x0 + 2.25, 0.72, z(3.55), false);
      this.box('darkMetal', 0.04, 0.2, 0.04, x0 + 2.25, 0.62, z(3.55), false);
      this.fixture(x0 + 2.25, 0.95, z(3.55), 0.01, 0.01, 0.01, 0, WARM, 3.5);
    }
  }

  // ---------------------------------------------------------------- salas especiais

  private specialRooms(): void {
    // Elevador de carga enferrujado (oeste, z -6..0): cabine aberta para o corredor
    {
      const x1 = -ER0;
      const x0 = x1 - 2.6;
      const z0 = ELEVATOR_Z - 1.25;
      const z1 = ELEVATOR_Z + 1.25;
      this.block('rustMetal', x0, z0 - 0.1, x1, z0, 0, CEIL);
      this.block('rustMetal', x0, z1, x1, z1 + 0.1, 0, CEIL);
      this.block('rustMetal', x0 - 0.1, z0, x0, z1, 0, CEIL);
      this.block('darkMetal', x0, z0, x1, z1, 0, 0.06);
      this.flat('rustMetal', x0, z0, x1, z1, 2.7, false);
      // portas pantográficas recolhidas nos cantos e o painel de andares
      for (const zz of [z0 + 0.12, z1 - 0.12]) for (let k = 0; k < 6; k++) this.block('darkMetal', x1 - 0.05 - k * 0.03, zz - 0.04, x1 - 0.03 - k * 0.03, zz + 0.04, 0.06, 2.35, false);
      this.block('darkMetal', x0 + 0.6, z1 - 0.02, x0 + 0.9, z1, 1.1, 1.6, false);
      this.block('cIndicator', x0 + 0.68, z1 - 0.04, x0 + 0.82, z1 - 0.02, 1.4, 1.45, false);
      this.fixture((x0 + x1) / 2, 2.65, ELEVATOR_Z, 0.12, 0.12, 0.12, 0, BULB, 3, true);
      // o resto do quarto atrás da cabine fica fechado
      this.block('cHotelWall', -ER1, z0 - 0.1, x0 - 0.1, z1 + 0.1, 0, CEIL);
    }
    // Sala de manutenção (leste, z 12..18): canos zumbindo e luz fria
    {
      const x0 = ER0;
      const x1 = ER1;
      for (let k = 0; k < 4; k++) {
        this.batch.add('rustPipe', cylinderGeometry(0.07 + k * 0.02, 6, this.lib.tile('rustPipe'), 10).rotateX(Math.PI / 2), x1 - 0.3 - k * 0.32, CEIL - 0.25 - (k % 2) * 0.2, MAINT_Z);
      }
      this.block('darkMetal', x1 - 1.2, MAINT_Z - 2.4, x1 - 0.1, MAINT_Z - 1.2, 0, 1.6);
      this.block('valveRed', x1 - 0.7, MAINT_Z + 1.6, x1 - 0.55, MAINT_Z + 1.9, 1.1, 1.4, false);
      this.fixture((x0 + x1) / 2, CEIL - 0.05, MAINT_Z, 0.2, 0.04, 1.0, 0, COLD, 6);
      // porta de manutenção entreaberta
      this.block('cHeavyDoor', ER0 + 0.05, MAINT_Z + 1.6 + 0.48, ER0 + 0.95, MAINT_Z + 1.6 + 0.54, 0, 2.1, false);
    }
    // Escada de emergência (leste, z -24..-18): porta corta-fogo fechada com placa SAÍDA → saída do nível
    {
      const zc = STAIR_Z + 1.6;
      const c = this.block('emergencyDoor', EC1 - 0.06, zc - 0.47, EC1 + 0.02, zc + 0.47, 0, 2.15);
      if (c) this.exitColliders.add(c.handle);
      this.box('exitGreen', 0.05, 0.25, 0.7, EC1 - 0.06, 2.5, zc, false);
      this.block('darkMetal', EC1 - 0.1, zc - 0.3, EC1 - 0.06, zc + 0.3, 1.0, 1.06, false);
      this.fixture(EC1 - 0.12, 2.75, zc, 0.06, 0.06, 0.2, 0, new THREE.Color(0.4, 1.0, 0.55), 2.5);
    }
  }

  /** Porta de vidro fosco (chegada do 37): a escadaria de azulejos brancos atrás, luz fria e água escorrendo. */
  private frostedDoorDressing(s: 1 | -1, z: number): void {
    const x = s * EC0;
    this.block('cColdLight', x + s * 0.05, z - 1.0, x + s * 0.07, z + 1.0, 0.92, 2.58, false);
    for (let k = 0; k < 4; k++) this.block('poolTile', x + s * (0.1 + k * 0.3), z - 1.0, x + s * (0.4 + k * 0.3), z + 1.0, 0, 0.2 * (k + 1), false);
    this.fixture(s * (CX - 0.2), 2.9, z, 0.12, 0.04, 0.5, 0, COLD, 4.5);
    this.puddle(s * (CX - 1.6), z - 0.4, 1.8);
    this.puddle(s * (CX - 3.4), z - 1.4, 1.1);
    this.block('cDarkConcrete', s * (CX - 0.02), z - 1.0, s * CX, z + 1.0, 0, 0.9, false);
  }

  /** O que fica atrás/em volta do jogador na chegada. */
  private arrivalProps(): void {
    // Porta de metal pesada na fachada sul (sempre lá: é por ela que se chega do Level 0)
    const z = -CZ;
    this.block('cHeavyDoor', HEAVY_DOOR_X - 0.65, z, HEAVY_DOOR_X + 0.65, z + 0.06, 0, 2.35, false);
    this.block('darkMetal', HEAVY_DOOR_X - 0.75, z, HEAVY_DOOR_X - 0.65, z + 0.08, 0, 2.45, false);
    this.block('darkMetal', HEAVY_DOOR_X + 0.65, z, HEAVY_DOOR_X + 0.75, z + 0.08, 0, 2.45, false);
    this.block('darkMetal', HEAVY_DOOR_X - 0.75, z, HEAVY_DOOR_X + 0.75, z + 0.08, 2.35, 2.45, false);
    this.block('rustMetal', HEAVY_DOOR_X - 0.45, z + 0.06, HEAVY_DOOR_X + 0.45, z + 0.12, 1.05, 1.12, false);
    for (const dx of [-0.5, 0.5]) for (const y of [0.3, 1.2, 2.1]) this.block('darkMetal', HEAVY_DOOR_X + dx - 0.03, z + 0.06, HEAVY_DOOR_X + dx + 0.03, z + 0.08, y, y + 0.06, false);
    this.fixture(HEAVY_DOOR_X, 2.9, -CZ + 0.15, 0.4, 0.04, 0.12, 0, COLD, 4);
    // Quarto de hotel de chegada (Level 94): mobiliado, abajur aceso, vista direta para o pátio
    this.hotelFurniture(HOTEL_ROOM_X, 1, true);
  }

  // ---------------------------------------------------------------- janelas da fachada (uma draw call)

  private buildWindows(): THREE.Mesh {
    const { rand } = this;
    const pos: number[] = [];
    const uv: number[] = [];
    const col: number[] = [];
    const idx: number[] = [];
    const W = 1.6;
    const H = 1.7;
    const quad = (cx: number, cy: number, cz: number, rotY: number, type: number, bright: THREE.Color) => {
      const rx = Math.cos(rotY);
      const rz = -Math.sin(rotY);
      const base = pos.length / 3;
      const u0 = type / WINDOW_ATLAS_CELLS;
      const u1 = (type + 1) / WINDOW_ATLAS_CELLS;
      const corners: [number, number, number, number][] = [
        [-1, -1, u0, 0],
        [1, -1, u1, 0],
        [1, 1, u1, 1],
        [-1, 1, u0, 1],
      ];
      for (const [a, b, u, v] of corners) {
        pos.push(cx + (rx * a * W) / 2, cy + (b * H) / 2, cz + (rz * a * W) / 2);
        uv.push(u, v);
        col.push(bright.r, bright.g, bright.b);
      }
      idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    };
    const c = new THREE.Color();
    const place = (cx: number, cz: number, rotY: number, floor: number) => {
      const cy = GF + (floor - 2) * STORY + 0.8 + H / 2;
      const r = rand();
      const type = r < 0.42 ? WINDOW_TYPES.dark : r < 0.62 ? WINDOW_TYPES.curtain : r < 0.76 ? WINDOW_TYPES.blinds : r < 0.93 ? WINDOW_TYPES.dirty : WINDOW_TYPES.bare;
      const lit = type !== WINDOW_TYPES.dark;
      const k = type === WINDOW_TYPES.dark ? 0.5 + rand() * 0.3 : type === WINDOW_TYPES.dirty ? 0.55 + rand() * 0.4 : 0.75 + rand() * 0.75;
      c.setRGB(k, k * (0.95 + rand() * 0.08), k * (0.9 + rand() * 0.15));
      const n = new THREE.Vector3(Math.sin(rotY), 0, Math.cos(rotY));
      const p = new THREE.Vector3(cx, cy, cz).addScaledVector(n, 0.02);
      quad(p.x, p.y, p.z, rotY, type, c);
      const spot: WindowSpot = { pos: p, normal: n, rotY, floor, lit, ground: false };
      if (lit || rand() < 0.25) this.spots.push(spot);
      else if (rand() < 0.08) this.pulseSpots.push(spot);
      if (lit && rand() < 0.03) this.pulseSpots.push(spot);
    };
    for (let floor = 2; floor <= FLOORS; floor++) {
      for (let z = -CZ + 3; z <= CZ - 2.9; z += 3) {
        place(CX, z, -Math.PI / 2, floor);
        place(-CX, z, Math.PI / 2, floor);
      }
      for (let x = -CX + 2; x <= CX - 1.9; x += 3) {
        place(x, CZ, Math.PI, floor);
        place(x, -CZ, 0, floor);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.setIndex(idx);
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, WINDOWS);
    mesh.name = 'level188 windows';
    mesh.matrixAutoUpdate = false;
    return mesh;
  }
}
