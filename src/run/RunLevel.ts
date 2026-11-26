import * as THREE from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';
import type { Physics } from '@/physics/Physics';
import type { MaterialLibrary } from '@/world/materials';
import type { Fixture, LightSystem } from '@/world/LightSystem';
import { MeshBatch, boxGeometry, cylinderGeometry, flatGeometry } from '@/world/geometry';
import { hash3, mulberry32 } from '@/world/rng';

/** Comprimento total do corredor (metros). O jogador corre de z = 0 para z = -LENGTH. */
export const RUN_LENGTH = 10000;
const SEG = 40;
const SEGMENTS = RUN_LENGTH / SEG;
/** Largura interna e pé-direito do corredor. */
export const RUN_WIDTH = 3.4;
/** A porta verde de saída (Level 94) fica na parede esquerda, a isso do fim do corredor (m). */
export const EXIT_DOOR_FROM_END = 4;
/** A porta de saída iluminada (Level 188) fica na parede direita, a isso do fim do corredor (m). */
export const LIT_DOOR_FROM_END = 9;
const H = 3.0;
const LANES = [-1.05, 0, 1.05];
const RED = new THREE.Color(1, 0.08, 0.04);

export type PickupKind = 'water' | 'bar';

// Materiais próprios do corredor (compartilhados e pré-compilados no carregamento)
const BEACON_MATERIAL = new THREE.MeshBasicMaterial({ color: 0xffffff });
const BOTTLE_MATERIAL = new THREE.MeshStandardMaterial({
  color: 0xdcecf0,
  roughness: 0.15,
  transparent: true,
  opacity: 0.75,
  emissive: 0x1c3236,
});
const BAR_MATERIAL = new THREE.MeshStandardMaterial({ color: 0xd9a020, roughness: 0.5, emissive: 0x2a1800 });
export const RUN_LEVEL_MATERIALS: readonly THREE.Material[] = [BEACON_MATERIAL, BOTTLE_MATERIAL, BAR_MATERIAL];

interface Pickup {
  readonly kind: PickupKind;
  readonly mesh: THREE.Object3D;
  taken: boolean;
}

interface BuildApi {
  box(key: string, w: number, h: number, d: number, x: number, y: number, z: number, rotY?: number, collide?: boolean, rotX?: number, rotZ?: number): void;
  cyl(key: string, r: number, len: number, x: number, y: number, z: number, rotY?: number, rotX?: number, rotZ?: number): void;
  raw(key: string, geo: THREE.BufferGeometry, x: number, y: number, z: number, rotY: number): void;
  collide(x: number, y: number, z: number, hx: number, hy: number, hz: number, rotY: number): void;
}

interface Segment {
  readonly index: number;
  readonly group: THREE.Group;
  readonly colliders: RAPIER.Collider[];
  readonly fixtures: Fixture[];
  readonly pickups: Pickup[];
}

/**
 * Level ! — um único corredor de hospital, reto, com exatamente 10 km.
 * Só existem na memória os trechos de 40 m em volta do jogador; cada trecho é gerado
 * deterministicamente pelo índice (voltar gera o mesmo trecho).
 */
export class RunLevel {
  private readonly segments = new Map<number, Segment>();
  private readonly beaconGeo = new THREE.SphereGeometry(0.11, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2);
  private readonly signGeo = new THREE.BoxGeometry(0.9, 0.28, 0.06);
  private readonly fixtureMat = BEACON_MATERIAL;
  private readonly bottleMat = BOTTLE_MATERIAL;
  private readonly barMat = BAR_MATERIAL;

  constructor(
    private readonly scene: THREE.Scene,
    private readonly physics: Physics,
    private readonly lights: LightSystem,
    private readonly lib: MaterialLibrary,
  ) {}

  /** Mantém carregados os trechos de um atrás até três à frente. */
  update(playerZ: number): void {
    const cur = Math.floor(-playerZ / SEG);
    for (let i = cur - 1; i <= cur + 3; i++) {
      if (i < -1 || i >= SEGMENTS) continue;
      if (!this.segments.has(i)) this.build(i);
    }
    for (const [i, s] of this.segments) if (i < cur - 2 || i > cur + 4) this.unload(s);
  }

  /** Coleta itens ao passar por cima (sem perder velocidade). Reaproveita o array de saída. */
  collect(pos: THREE.Vector3, time: number, got: PickupKind[]): PickupKind[] {
    got.length = 0;
    for (const s of this.segments.values()) {
      for (const p of s.pickups) {
        if (p.taken) continue;
        p.mesh.rotation.y = time * 2;
        p.mesh.position.y = 0.2 + Math.sin(time * 3 + p.mesh.id) * 0.04;
        if (Math.abs(p.mesh.position.x - pos.x) < 0.75 && Math.abs(p.mesh.position.z - pos.z) < 0.9) {
          p.taken = true;
          p.mesh.visible = false;
          got.push(p.kind);
        }
      }
    }
    return got;
  }

  dispose(): void {
    for (const s of [...this.segments.values()]) this.unload(s);
  }

  // ------------------------------------------------------------------ geração

  private build(i: number): void {
    const rand = mulberry32(Math.floor(hash3(i, 7, 501) * 2 ** 31));
    const lib = this.lib;
    const batch = new MeshBatch();
    const colliders: RAPIER.Collider[] = [];
    const group = new THREE.Group();
    const pickups: Pickup[] = [];
    const z0 = -i * SEG;
    const zc = z0 - SEG / 2;
    const half = RUN_WIDTH / 2;
    const box = (key: string, w: number, h: number, d: number, x: number, y: number, z: number, rotY = 0, collide = false, rotX = 0, rotZ = 0) => {
      batch.add(key, boxGeometry(w, h, d, lib.tile(key)), x, y, z, rotY, rotX, rotZ);
      if (collide) colliders.push(this.physics.addStaticBox({ x, y, z }, { x: w / 2, y: h / 2, z: d / 2 }, rotY));
    };
    const cyl = (key: string, r: number, len: number, x: number, y: number, z: number, rotY = 0, rotX = 0, rotZ = 0) =>
      batch.add(key, cylinderGeometry(r, len, lib.tile(key), 10), x, y, z, rotY, rotX, rotZ);
    const api: BuildApi = {
      box,
      cyl,
      raw: (key, geo, x, y, z, rotY) => batch.add(key, geo, x, y, z, rotY),
      collide: (x, y, z, hx, hy, hz, rotY) => colliders.push(this.physics.addStaticBox({ x, y, z }, { x: hx, y: hy, z: hz }, rotY)),
    };

    // Piso de linóleo, forro, paredes brancas encardidas com azulejo verde-azulado embaixo
    batch.add('linoleum', flatGeometry(RUN_WIDTH, SEG, lib.tile('linoleum'), true), 0, 0, zc);
    batch.add('ceilingTile', flatGeometry(RUN_WIDTH, SEG, lib.tile('ceilingTile'), false), 0, H, zc);
    colliders.push(this.physics.addStaticBox({ x: 0, y: -0.5, z: zc }, { x: half + 0.5, y: 0.5, z: SEG / 2 }));
    for (const side of [-1, 1]) {
      box('hospitalWall', 0.3, H, SEG + 0.02, side * (half + 0.15), H / 2, zc, 0, true);
      box('hospitalTile', 0.04, 1.2, SEG, side * (half - 0.02), 0.6, zc);
      box('darkMetal', 0.04, 0.12, SEG, side * (half - 0.03), 1.2, zc);
      cyl('darkMetal', 0.025, SEG, side * (half - 0.09), 0.92, zc, 0, Math.PI / 2);
    }

    // Tampa traseira (de onde a horda sai) e, no fim dos 10 km, uma cortina de vapor e água
    // com luz azul-piscina atrás: atravessá-la é cair numa piscina funda do Level 37
    if (i === -1) box('hospitalWall', RUN_WIDTH + 0.6, H, 0.3, 0, H / 2, z0, 0, true);
    if (i === SEGMENTS - 1) {
      const zEnd = -RUN_LENGTH;
      box('hospitalWall', RUN_WIDTH + 0.6, H, 0.3, 0, H / 2, zEnd - 0.15, 0, true);
      const glow = new THREE.Mesh(new THREE.PlaneGeometry(RUN_WIDTH, H), lib.get('poolGlow'));
      glow.position.set(0, H / 2, zEnd + 0.02);
      group.add(glow);
      // porta verde de saída na parede esquerda, com luz do dia vazando pelas frestas (Level 94)
      const dz = zEnd + EXIT_DOOR_FROM_END;
      const wx = -half + 0.04;
      box('mGreenDoor', 0.08, 2.2, 1.3, wx, 1.1, dz);
      box('darkMetal', 0.1, 2.35, 0.1, wx, 1.17, dz - 0.7);
      box('darkMetal', 0.1, 2.35, 0.1, wx, 1.17, dz + 0.7);
      box('darkMetal', 0.12, 0.05, 0.9, wx + 0.06, 1.05, dz);
      const crack = new THREE.Mesh(new THREE.PlaneGeometry(1.3, 0.04).rotateY(Math.PI / 2), lib.get('mDaylight'));
      crack.position.set(wx + 0.05, 0.02, dz);
      group.add(crack);
      const crack2 = new THREE.Mesh(new THREE.PlaneGeometry(0.03, 2.2).rotateY(Math.PI / 2), lib.get('mDaylight'));
      crack2.position.set(wx + 0.05, 1.1, dz + 0.66);
      group.add(crack2);
      const exitSign = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.28, 0.9), lib.get('exitGreen'));
      exitSign.position.set(wx + 0.05, 2.55, dz);
      group.add(exitSign);
      // porta de saída iluminada na parede direita: luz branca fria estourando pelas frestas (Level 188)
      const lz = zEnd + LIT_DOOR_FROM_END;
      const rx = half - 0.04;
      box('hospitalDoor', 0.08, 2.2, 1.3, rx, 1.1, lz);
      box('darkMetal', 0.1, 2.35, 0.1, rx, 1.17, lz - 0.7);
      box('darkMetal', 0.1, 2.35, 0.1, rx, 1.17, lz + 0.7);
      box('cColdLight', 0.02, 0.05, 1.3, rx - 0.05, 0.025, lz);
      box('cColdLight', 0.02, 2.2, 0.04, rx - 0.05, 1.1, lz - 0.64);
      box('cColdLight', 0.02, 2.2, 0.04, rx - 0.05, 1.1, lz + 0.64);
      box('cColdLight', 0.02, 0.05, 1.3, rx - 0.05, 2.2, lz);
      box('cFrosted', 0.03, 0.5, 0.6, rx - 0.04, 1.6, lz);
      box('exitGreen', 0.06, 0.28, 0.9, rx - 0.05, 2.55, lz);
      for (let k = 0; k < 3; k++) {
        const curtain = new THREE.Mesh(new THREE.PlaneGeometry(RUN_WIDTH, H, 1, 1), lib.get('poolCurtain'));
        curtain.position.set(0, H / 2, zEnd + 0.4 + k * 0.5);
        group.add(curtain);
      }
    }

    // Giroflex vermelhos a cada 10 m (alguns queimados = trechos escuros)
    const beaconSpecs: { z: number; dead: boolean }[] = [];
    for (let k = 0; k < 4; k++) {
      const z = z0 - 5 - k * 10;
      beaconSpecs.push({ z, dead: rand() < 0.13 });
      cyl('darkMetal', 0.13, 0.06, 0, H - 0.03, z);
    }
    const beaconMesh = new THREE.InstancedMesh(this.beaconGeo, this.fixtureMat, beaconSpecs.length);
    const fixtures: Fixture[] = [];
    const m = new THREE.Matrix4();
    beaconSpecs.forEach((b, k) => {
      beaconMesh.setMatrixAt(k, m.makeTranslation(0, H - 0.06, b.z).multiply(new THREE.Matrix4().makeRotationX(Math.PI)));
      beaconMesh.setColorAt(k, RED);
      fixtures.push({
        pos: new THREE.Vector3(0, H - 0.1, b.z),
        color: RED,
        brightness: 11,
        broken: false,
        dead: b.dead,
        beacon: true,
        phase: hash3(i, k, 77) * 100,
        mesh: beaconMesh,
        index: k,
        power: 1,
        written: -1,
      });
    });
    beaconMesh.instanceMatrix.needsUpdate = true;
    beaconMesh.frustumCulled = false;
    group.add(beaconMesh);
    for (const f of fixtures) this.lights.add(f);

    // Placas SAÍDA / EXIT penduradas a cada 6 m: perspectiva infinita de luzes
    const greens: number[] = [];
    const reds: number[] = [];
    for (let z = z0 - 3; z > z0 - SEG; z -= 6) {
      (rand() < 0.7 ? greens : reds).push(z);
      for (const s of [-0.35, 0.35]) cyl('darkMetal', 0.01, 0.3, s, H - 0.15, z);
    }
    for (const [list, key] of [
      [greens, 'exitGreen'],
      [reds, 'exitRed'],
    ] as const) {
      if (!list.length) continue;
      const signs = new THREE.InstancedMesh(this.signGeo, lib.get(key), list.length);
      list.forEach((z, k) => signs.setMatrixAt(k, m.makeTranslation(0, H - 0.44, z)));
      signs.instanceMatrix.needsUpdate = true;
      signs.frustumCulled = false;
      group.add(signs);
    }

    // Portas duplas laterais, todas trancadas
    for (let z = z0 - 6.5; z > z0 - SEG + 2; z -= 13) {
      const side = rand() < 0.5 ? -1 : 1;
      const x = side * (half - 0.03);
      box('darkMetal', 0.08, 2.3, 1.7, x, 1.15, z);
      for (const s of [-0.42, 0.42]) {
        box('hospitalDoor', 0.06, 2.15, 0.8, x - side * 0.02, 1.08, z + s);
        box('darkMetal', 0.07, 0.35, 0.25, x - side * 0.025, 1.55, z + s); // janelinha escura
        box('rustPipe', 0.05, 0.05, 0.6, x - side * 0.07, 1.0, z + s);
      }
    }

    // Obstáculos: sempre deixam pelo menos uma faixa livre
    if (i >= 0) {
      let z = z0 - (i === 0 ? 18 : 4 + rand() * 4);
      while (z > z0 - SEG + 3) {
        const free = Math.floor(rand() * 3);
        const blocked = LANES.map((_, k) => k).filter((k) => k !== free && rand() < 0.75);
        if (!blocked.length) blocked.push((free + 1) % 3);
        for (const k of blocked) this.obstacle(rand, api, LANES[k] ?? 0, z + (rand() - 0.5) * 1.5);
        // cortina rasgada atravessando (só visual)
        if (rand() < 0.12) {
          const curtain = new THREE.Mesh(new THREE.PlaneGeometry(1.4, 2.1), lib.get('curtain'));
          curtain.position.set(LANES[Math.floor(rand() * 3)] ?? 0, 1.4, z - 2.5);
          curtain.rotation.y = (rand() - 0.5) * 0.4;
          group.add(curtain);
          box('darkMetal', RUN_WIDTH, 0.03, 0.03, 0, 2.47, z - 2.5);
        }
        z -= 6 + rand() * 6;
      }
      // Água de Amêndoa / barras de energia em pontos estratégicos
      if (rand() < 0.55) {
        const kind: PickupKind = rand() < 0.6 ? 'water' : 'bar';
        const lane = LANES[Math.floor(rand() * 3)] ?? 0;
        const pz = z0 - 8 - rand() * (SEG - 16);
        const item = new THREE.Group();
        if (kind === 'water') {
          const b = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.05, 0.24, 12), this.bottleMat);
          const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.04, 8), this.barMat);
          cap.position.y = 0.14;
          item.add(b, cap);
        } else item.add(new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.035, 0.06), this.barMat));
        item.position.set(lane, 0.2, pz);
        group.add(item);
        pickups.push({ kind, mesh: item, taken: false });
      }
    }

    group.add(batch.build((k) => lib.get(k)));
    this.scene.add(group);
    this.segments.set(i, { index: i, group, colliders, fixtures, pickups });
  }

  /** Macas tombadas, cadeiras de rodas, carrinhos caídos, cilindros de oxigênio, caixas. */
  private obstacle(rand: () => number, api: BuildApi, x: number, z: number): void {
    const { box, cyl } = api;
    const r = rand();
    const yaw = (rand() - 0.5) * 0.6;
    if (r < 0.24) {
      // maca tombada de lado (alta: desviar)
      box('mattress', 0.12, 0.7, 1.9, x, 0.45, z, yaw, false, 0, 0.15);
      box('rustPipe', 0.05, 0.9, 1.95, x + 0.1, 0.45, z, yaw);
      for (const s of [-0.85, 0.85]) cyl('rustPipe', 0.025, 0.6, x + 0.35, 0.3, z + s, yaw, 0, Math.PI / 2);
      api.collide(x, 0.5, z, 0.32, 0.5, 0.95, yaw);
    } else if (r < 0.42) {
      // maca desabada (baixa: dá para pular)
      box('mattress', 0.65, 0.14, 1.9, x, 0.36, z, yaw);
      box('rustPipe', 0.6, 0.05, 1.95, x, 0.27, z, yaw);
      for (const s of [-0.8, 0.8]) box('rustPipe', 0.04, 0.3, 0.04, x + 0.25, 0.12, z + s, yaw, false, 0, 0.6);
      api.collide(x, 0.22, z, 0.33, 0.22, 0.95, yaw);
    } else if (r < 0.58) {
      // cadeira de rodas enferrujada
      box('mattress', 0.45, 0.06, 0.42, x, 0.5, z, yaw);
      box('mattress', 0.45, 0.45, 0.05, x, 0.75, z + 0.2, yaw);
      for (const s of [-1, 1]) api.raw('oilyMetal', new THREE.TorusGeometry(0.28, 0.025, 6, 18).rotateY(Math.PI / 2), x + s * 0.26, 0.3, z, yaw);
      api.collide(x, 0.45, z, 0.32, 0.45, 0.32, yaw);
    } else if (r < 0.72) {
      // carrinho de instrumentos caído + instrumentos espalhados (baixo: pular)
      box('darkMetal', 0.5, 0.42, 0.85, x, 0.21, z, yaw, false, 0, 0.1);
      for (let k = 0; k < 6; k++) box('rustPipe', 0.12, 0.02, 0.04, x + (rand() - 0.5) * 1.2, 0.01, z + (rand() - 0.5) * 1.4, rand() * 3);
      api.collide(x, 0.21, z, 0.27, 0.21, 0.43, yaw);
    } else if (r < 0.84) {
      // cilindros de oxigênio rolados no chão
      for (let k = 0; k < 3; k++) cyl('oxygen', 0.1, 1.1, x + (rand() - 0.5) * 0.4, 0.1, z + (k - 1) * 0.25, yaw + Math.PI / 2, 0, Math.PI / 2);
      api.collide(x, 0.1, z, 0.55, 0.1, 0.4, yaw);
    } else {
      // pilha de caixas
      let y = 0;
      for (let k = 0; k < 3; k++) {
        const s = 0.45 + rand() * 0.25;
        box('cardboard', s, s, s, x + (rand() - 0.5) * 0.15, y + s / 2, z + (rand() - 0.5) * 0.15, rand());
        y += s;
      }
      api.collide(x, y / 2, z, 0.38, y / 2, 0.38, 0);
    }
  }

  private unload(s: Segment): void {
    this.scene.remove(s.group);
    s.group.traverse((o) => {
      if (o instanceof THREE.Mesh && o.geometry !== this.beaconGeo && o.geometry !== this.signGeo) o.geometry.dispose();
    });
    this.physics.removeColliders(s.colliders);
    this.lights.remove(s.fixtures);
    this.segments.delete(s.index);
  }
}
