import * as THREE from 'three';
import {
  buildFaceling,
  buildHound,
  buildPartygoer,
  buildSkinStealer,
  buildSmiler,
  type HoundRig,
  type HumanoidRig,
} from '@/entities/models';
import { mulberry32 } from '@/world/rng';
import { RUN_WIDTH } from './RunLevel';

type RunnerKind = 'faceling' | 'skinstealer' | 'hound' | 'smiler' | 'partygoer';

interface Runner {
  readonly kind: RunnerKind;
  readonly obj: THREE.Object3D;
  readonly x: number;
  /** Metros atrás da linha de frente. */
  readonly depth: number;
  readonly phase: number;
  readonly cadence: number;
  readonly human?: HumanoidRig;
  readonly hound?: HoundRig;
  readonly sprite?: THREE.Sprite;
  leap: number;
}

// Tamanho da horda: dezenas de entidades, mas cada corpo articulado custa ~13 draw calls
const FACELINGS = 7;
const SKIN_STEALERS = 5;
const HOUNDS = 6;
const SMILERS = 14;
/** Quem está mais fundo que isso na multidão é só silhueta: membros animados a cada 3 quadros. */
const REAR_DEPTH_M = 6;
const REAR_ANIM_EVERY = 3;

/** Velocidade-base da horda (o jogador corre a 6,3 m/s no Level !). */
const BASE_SPEED = 5.4;

/**
 * A horda do Level !: dezenas de entidades correndo juntas atrás do jogador numa velocidade alta e constante.
 * Se ficar longe demais ela acelera (sempre há pressão); se o jogador parar, tropeçar ou ficar
 * olhando para trás, ela alcança.
 */
export class Horde {
  readonly group = new THREE.Group();
  /** Posição z da linha de frente (o jogador corre para -z). */
  front = 30;
  active = false;
  speed = BASE_SPEED;
  private readonly runners: Runner[] = [];
  private frameIndex = 0;
  /** Luz vermelha estroboscópica que acompanha a horda (emprestada do pool de luzes). */
  private strobe: THREE.PointLight | null = null;
  private readonly rand = mulberry32(1313);

  constructor() {
    const r = this.rand;
    const lane = () => (r() - 0.5) * (RUN_WIDTH - 0.6);
    const add = (kind: RunnerKind, obj: THREE.Object3D, depth: number, extra: Partial<Runner> = {}) => {
      obj.rotation.y = Math.PI; // todos correm para -z
      this.group.add(obj);
      this.runners.push({ kind, obj, x: lane(), depth, phase: r() * 10, cadence: 0.9 + r() * 0.3, leap: 0, ...extra });
    };
    for (let k = 0; k < FACELINGS; k++) {
      const rig = buildFaceling(r, false, r() < 0.55);
      add('faceling', rig.root, 1 + r() * 9, { human: rig });
    }
    for (let k = 0; k < SKIN_STEALERS; k++) {
      const rig = buildSkinStealer();
      add('skinstealer', rig.root, 2 + r() * 9, { human: rig });
    }
    for (let k = 0; k < HOUNDS; k++) {
      const rig = buildHound();
      add('hound', rig.root, r() * 5, { hound: rig });
    }
    // Partygoers: raros
    const party = r() < 0.5 ? (r() < 0.3 ? 2 : 1) : 0;
    for (let k = 0; k < party; k++) {
      const rig = buildPartygoer();
      add('partygoer', rig.root, 3 + r() * 6, { human: rig });
    }
    // Smilers: dezenas de olhos e sorrisos na frente e no meio da multidão
    for (let k = 0; k < SMILERS; k++) {
      const s = buildSmiler();
      s.material.opacity = 0.9;
      const holder = new THREE.Group();
      holder.add(s);
      s.position.y = 1.2 + r() * 1.1;
      add('smiler', holder, r() * 7, { sprite: s });
    }
    for (const run of this.runners) if (run.human) run.human.hips.userData.baseY = run.human.hips.position.y;
    // Muitas entidades: sem sombra para manter o FPS
    this.group.traverse((o) => {
      o.castShadow = false;
      o.receiveShadow = false;
    });
    this.group.visible = false;
  }

  /** Recebe/devolve a luz do estrobo (ver LightSystem.borrowLight). */
  attachStrobe(light: THREE.PointLight | null): void {
    this.strobe = light;
    if (!light) return;
    light.color.set(0xff1a0a);
    light.distance = 16;
    light.decay = 1.6;
    light.intensity = 0;
  }

  start(front: number): void {
    this.front = front;
    this.active = true;
    this.group.visible = true;
  }

  /** Distância (m) entre a linha de frente e o jogador; ≤ 0 = alcançado. */
  gap(playerZ: number): number {
    return this.front - playerZ;
  }

  update(dt: number, playerZ: number, playerSpeed: number, time: number): void {
    if (!this.active) return;
    const gap = this.gap(playerZ);
    // Elástico: longe demais → acelera para manter a pressão; perto → velocidade constante e implacável
    const want = gap > 34 ? Math.max(BASE_SPEED, playerSpeed + 1.6) : BASE_SPEED;
    this.speed += (want - this.speed) * Math.min(1, dt * 1.5);
    this.front -= this.speed * dt;
    if (this.strobe) {
      this.strobe.position.set(0, 2.6, this.front + 2);
      this.strobe.intensity = Math.pow(Math.max(0, Math.sin(time * 13)), 6) * 45 + 4;
    }

    this.frameIndex++;
    for (const run of this.runners) {
      const t = time * run.cadence + run.phase;
      const sway = Math.sin(t * 1.7) * 0.18;
      const o = run.obj;
      o.position.set(run.x + sway, 0, this.front + run.depth + Math.sin(t * 0.9) * 0.4);
      const animate = run.depth < REAR_DEPTH_M || this.frameIndex % REAR_ANIM_EVERY === 0;
      if (run.human) {
        if (animate) this.runHuman(run, t * 11, run.kind === 'skinstealer');
      } else if (run.hound) this.gallop(run, t * 12, dt);
      else if (run.sprite) {
        run.sprite.position.y += Math.sin(t * 6) * 0.004;
        run.sprite.material.opacity = 0.55 + Math.random() * 0.45;
      }
    }
  }

  private runHuman(run: Runner, ph: number, erratic: boolean): void {
    const rig = run.human;
    if (!rig) return;
    const s = Math.sin(ph);
    const jerk = erratic && Math.random() < 0.08 ? (Math.random() - 0.5) * 1.2 : 0;
    rig.legL.upper.rotation.x = s * 0.95 + jerk;
    rig.legR.upper.rotation.x = -s * 0.95;
    rig.legL.lower.rotation.x = Math.max(0, -Math.cos(ph)) * 1.4;
    rig.legR.lower.rotation.x = Math.max(0, Math.cos(ph)) * 1.4;
    rig.armL.upper.rotation.x = -s * (erratic ? 1.3 : 0.9);
    rig.armR.upper.rotation.x = s * (erratic ? 1.3 : 0.9);
    rig.armL.lower.rotation.x = -0.9;
    rig.armR.lower.rotation.x = erratic ? 0.6 : -0.9;
    rig.spine.rotation.x = 0.35 + (erratic ? Math.sin(ph * 0.5) * 0.25 : 0);
    rig.head.rotation.z = erratic ? Math.sin(ph * 0.3) * 0.6 : 0;
    rig.hips.position.y = (rig.hips.userData.baseY as number) + Math.abs(Math.cos(ph)) * 0.08;
  }

  private gallop(run: Runner, ph: number, dt: number): void {
    const rig = run.hound;
    if (!rig) return;
    rig.legs.forEach((l, i) => {
      const p = ph + (i < 2 ? 0 : Math.PI * 0.6);
      const front = i < 2;
      l.upper.rotation.x = (front ? 0.5 : -0.6) + Math.sin(p) * 0.8;
      l.lower.rotation.x = (front ? -1.1 : 1.2) + Math.max(0, Math.cos(p)) * 0.8 * (front ? -1 : 1);
    });
    // Saltos por cima de macas e carrinhos
    if (run.leap <= 0 && Math.random() < dt * 0.5) run.leap = 1;
    let y = 0;
    if (run.leap > 0) {
      run.leap = Math.max(0, run.leap - dt * 1.7);
      y = Math.sin((1 - run.leap) * Math.PI) * 1.0;
    }
    rig.body.position.y = 0.52 + Math.abs(Math.sin(ph)) * 0.08 + y;
    rig.body.rotation.x = run.leap > 0 ? -0.3 + (1 - run.leap) * 0.6 : 0;
  }

  dispose(scene: THREE.Scene): void {
    scene.remove(this.group);
    this.group.traverse((o) => {
      if (o instanceof THREE.Mesh || o instanceof THREE.Sprite) o.geometry.dispose();
    });
  }
}
