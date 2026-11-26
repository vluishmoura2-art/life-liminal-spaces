import * as THREE from 'three';
import type { LoopHandle } from '@/audio/AudioEngine';
import type { Physics } from '@/physics/Physics';
import type { Flashlight } from '@/player/Flashlight';
import { Entity, type EntityContext } from '@/entities/Entity';
import { initRig, walkPose } from '@/entities/Creatures';
import { buildSkinStealer, type HumanoidRig } from '@/entities/models';
import { BROKEN_WINDOW, PULSE, SHARD, WATCHER_FACE, WATCHER_SILHOUETTE } from './courtMaterials';
import { CX, CZ, FIRE_DOORS, RING_X, RING_Z, type WindowSpot } from './CourtLevel';

const HIDDEN = new THREE.Matrix4().makeScale(0, 0, 0);
const tmpM = new THREE.Matrix4();
const tmpQ = new THREE.Quaternion();
const tmpE = new THREE.Euler();
const tmpS = new THREE.Vector3();
const tmpV = new THREE.Vector3();
const tmpV2 = new THREE.Vector3();
const camPos = new THREE.Vector3();
const camDir = new THREE.Vector3();

/** Encarar uma silhueta por mais que isso (s) estoura a janela. */
export const STARE_LIMIT_S = 3;
/** Lanterna apontada para uma janela ocupada por mais que isso (s). */
const LIGHT_LIMIT_S = 0.45;
const MAX_SIL = 22;
const MAX_FACE = 8;
const MAX_BROKEN = 48;
const MAX_SHARDS = 180;
/** Quantos Windows observando ao mesmo tempo. */
const ACTIVE_SIL = 15;
const ACTIVE_FACE = 4;
const ACTIVE_GROUND = 3;
const EYES = new THREE.Color(1.5, 1.5, 1.45);
const EYES_RED = new THREE.Color(2.6, 0.12, 0.06);
const PULSE_RED = new THREE.Color(1.9, 0.08, 0.04);
const PULSE_WHITE = new THREE.Color(1.5, 1.55, 1.7);

interface Watcher {
  spot: WindowSpot;
  face: boolean;
  slot: number;
  gaze: number;
  lit: number;
}

export interface WatcherInput {
  camera: THREE.Camera;
  physics: Physics;
  flashlight: Flashlight;
  player: THREE.Vector3;
  /** 0 = pátio aberto, 1 = dentro. */
  indoors: number;
  elapsed: number;
  playing: boolean;
}

export interface WatcherEvent {
  readonly pos: THREE.Vector3;
  readonly shatter: boolean;
}

/**
 * Os Windows: silhuetas negras de olhos brancos e rostos pálidos amassados no vidro, nos andares
 * de cima e atrás das janelas do térreo. Nunca descem. Trocam de janela quando ninguém está olhando;
 * encarar uma por 3 s (ou apontar a lanterna) faz a fita chiar e o vidro estourar.
 */
export class WindowWatchers {
  readonly group = new THREE.Group();
  private readonly sil: THREE.InstancedMesh;
  private readonly faces: THREE.InstancedMesh;
  private readonly broken: THREE.InstancedMesh;
  private readonly pulse: THREE.InstancedMesh;
  private readonly active: Watcher[] = [];
  private readonly freeSil: number[] = [];
  private readonly freeFace: number[] = [];
  private readonly upper: WindowSpot[];
  private readonly ground: WindowSpot[];
  private readonly used = new Set<WindowSpot>();
  private readonly pulses: { spot: WindowSpot; red: boolean; f: number; ph: number }[] = [];
  private brokenCount = 0;
  private relocate = 3;
  private exposure = 0;
  private redEyes = 0;
  private readonly color = new THREE.Color();
  readonly shards: GlassShards;
  /** 0..1: quão perto de estourar está a janela mais encarada (para o chiado da fita). */
  stare = 0;

  constructor(
    spots: readonly WindowSpot[],
    pulseSpots: readonly WindowSpot[],
    private readonly rand: () => number,
  ) {
    this.upper = spots.filter((s) => !s.ground && s.lit);
    this.ground = spots.filter((s) => s.ground);
    const mk = (geo: THREE.BufferGeometry, mat: THREE.Material, n: number, colored: boolean) => {
      const m = new THREE.InstancedMesh(geo, mat, n);
      m.frustumCulled = false;
      for (let i = 0; i < n; i++) {
        m.setMatrixAt(i, HIDDEN);
        if (colored) m.setColorAt(i, EYES);
      }
      this.group.add(m);
      return m;
    };
    this.sil = mk(new THREE.PlaneGeometry(0.78, 1.56), WATCHER_SILHOUETTE, MAX_SIL, true);
    this.faces = mk(new THREE.PlaneGeometry(1.05, 1.05), WATCHER_FACE, MAX_FACE, false);
    this.broken = mk(new THREE.PlaneGeometry(1.7, 1.75), BROKEN_WINDOW, MAX_BROKEN, false);
    const pulseList = pulseSpots.slice(0, 14);
    this.pulse = mk(new THREE.PlaneGeometry(1.5, 1.6), PULSE, Math.max(1, pulseList.length), true);
    pulseList.forEach((spot, i) => {
      this.pulses.push({ spot, red: rand() < 0.55, f: 0.6 + rand() * 2.2, ph: rand() * 10 });
      this.place(this.pulse, i, spot.pos, spot.rotY, 0.012, 0);
    });
    for (let i = MAX_SIL - 1; i >= 0; i--) this.freeSil.push(i);
    for (let i = MAX_FACE - 1; i >= 0; i--) this.freeFace.push(i);
    this.shards = new GlassShards();
    this.group.add(this.shards.mesh);
    for (let i = 0; i < ACTIVE_SIL; i++) this.spawn(false, false, null);
    for (let i = 0; i < ACTIVE_FACE; i++) this.spawn(true, false, null);
    for (let i = 0; i < ACTIVE_GROUND; i++) this.spawn(false, true, null);
  }

  /** Atualiza tudo; devolve o evento de uma janela estourando (se houver). */
  update(dt: number, inp: WatcherInput): WatcherEvent | null {
    inp.camera.getWorldPosition(camPos);
    inp.camera.getWorldDirection(camDir);
    this.updatePulses(inp.elapsed);
    this.shards.update(dt);

    let best: Watcher | null = null;
    let bestDot = -1;
    let event: WatcherEvent | null = null;
    for (let i = this.active.length - 1; i >= 0; i--) {
      const w = this.active[i];
      if (!w) continue;
      const s = w.spot;
      // do térreo, somem quando o jogador chega perto (nunca são alcançados)
      if (s.ground && Math.hypot(inp.player.x - s.pos.x, inp.player.z - s.pos.z) < (this.inView(s, 0.5) ? 3.5 : 8)) {
        this.release(i);
        continue;
      }
      const to = tmpV.copy(s.pos).sub(camPos);
      const d = to.length();
      const front = -to.dot(s.normal) > 0;
      const dot = to.divideScalar(Math.max(d, 0.001)).dot(camDir);
      const need = Math.cos(Math.max(0.025, Math.atan(0.75 / d)));
      if (front && dot > need && dot > bestDot) {
        bestDot = dot;
        best = w;
      }
      // lanterna apontada para a janela
      const target = tmpV2.copy(s.pos).addScaledVector(s.normal, s.ground ? 1.15 : 0.25);
      const lit = inp.playing && front && inp.flashlight.illuminates(target, inp.camera, inp.physics, 48);
      w.lit = lit ? w.lit + dt : Math.max(0, w.lit - dt * 2);
      if (w !== best) w.gaze = Math.max(0, w.gaze - dt * 1.2);
    }
    if (best && inp.playing) {
      const s = best.spot;
      const target = tmpV2.copy(s.pos).addScaledVector(s.normal, s.ground ? 1.15 : 0.25);
      if (inp.physics.lineOfSight(camPos, target, 0.6)) best.gaze += dt;
      else best.gaze = Math.max(0, best.gaze - dt * 1.2);
    }
    this.stare = 0;
    for (let i = this.active.length - 1; i >= 0; i--) {
      const w = this.active[i];
      if (!w) continue;
      this.stare = Math.max(this.stare, w.gaze / STARE_LIMIT_S, w.lit / LIGHT_LIMIT_S);
      if (!event && (w.gaze > STARE_LIMIT_S || w.lit > LIGHT_LIMIT_S)) event = this.trigger(i);
    }

    // trocam de janela quando ninguém está olhando
    this.relocate -= dt;
    if (this.relocate <= 0) {
      this.relocate = 2.5 + this.rand() * 4;
      const i = Math.floor(this.rand() * this.active.length);
      const w = this.active[i];
      if (w && !this.inView(w.spot, 0.35)) {
        const face = w.face;
        const ground = w.spot.ground;
        this.release(i);
        this.spawn(face, ground, inp.player);
      }
      this.refill(inp.player);
    }

    // exposto no meio do pátio por muito tempo: todos os olhos ficam vermelhos de uma vez
    this.exposure = inp.indoors < 0.3 && inp.playing ? this.exposure + dt : Math.max(0, this.exposure - dt * 0.5);
    if (this.exposure > 32) {
      this.exposure = -10 * this.rand();
      this.redEyes = 1.4;
    }
    if (this.redEyes > 0) {
      this.redEyes -= dt;
      const on = this.redEyes > 0;
      for (const w of this.active) if (!w.face) this.sil.setColorAt(w.slot, on ? EYES_RED : EYES);
      if (this.sil.instanceColor) this.sil.instanceColor.needsUpdate = true;
    }
    return event;
  }

  /** Os olhos acabaram de ficar vermelhos (para o modo disparar estática e som). */
  get allEyes(): boolean {
    return this.redEyes > 1.35;
  }

  private inView(s: WindowSpot, minDot: number): boolean {
    tmpS.copy(s.pos).sub(camPos).normalize();
    return tmpS.dot(camDir) > minDot;
  }

  private place(mesh: THREE.InstancedMesh, slot: number, pos: THREE.Vector3, rotY: number, push: number, yOff: number): void {
    tmpQ.setFromEuler(tmpE.set(0, rotY, 0));
    const n = tmpS.set(Math.sin(rotY), 0, Math.cos(rotY));
    tmpV.copy(pos).addScaledVector(n, push);
    tmpV.y += yOff;
    mesh.setMatrixAt(slot, tmpM.compose(tmpV, tmpQ, new THREE.Vector3(1, 1, 1)));
    mesh.instanceMatrix.needsUpdate = true;
  }

  private spawn(face: boolean, ground: boolean, player: THREE.Vector3 | null): void {
    const pool = ground ? this.ground : this.upper;
    const free = face ? this.freeFace : this.freeSil;
    if (!pool.length || !free.length) return;
    for (let tries = 0; tries < 30; tries++) {
      const s = pool[Math.floor(this.rand() * pool.length)];
      if (!s || this.used.has(s)) continue;
      if (face && s.floor > 6) continue;
      if (player) {
        if (this.inView(s, 0.25)) continue;
        if (Math.hypot(player.x - s.pos.x, player.z - s.pos.z) < (ground ? 12 : 6)) continue;
      }
      const slot = free.pop();
      if (slot === undefined) return;
      this.used.add(s);
      this.active.push({ spot: s, face, slot, gaze: 0, lit: 0 });
      if (face) this.place(this.faces, slot, s.pos, s.rotY, 0.015, 0.05);
      else {
        this.place(this.sil, slot, s.pos, s.rotY, 0.015, -0.05 + this.rand() * 0.05);
        this.sil.setColorAt(slot, EYES);
        if (this.sil.instanceColor) this.sil.instanceColor.needsUpdate = true;
      }
      return;
    }
  }

  private refill(player: THREE.Vector3): void {
    const count = (face: boolean, ground: boolean) => this.active.filter((w) => w.face === face && w.spot.ground === ground).length;
    if (count(false, false) < ACTIVE_SIL) this.spawn(false, false, player);
    if (count(true, false) < ACTIVE_FACE) this.spawn(true, false, player);
    if (count(false, true) < ACTIVE_GROUND) this.spawn(false, true, player);
  }

  private release(i: number): void {
    const w = this.active[i];
    if (!w) return;
    this.active.splice(i, 1);
    this.used.delete(w.spot);
    if (w.face) {
      this.faces.setMatrixAt(w.slot, HIDDEN);
      this.faces.instanceMatrix.needsUpdate = true;
      this.freeFace.push(w.slot);
    } else {
      this.sil.setMatrixAt(w.slot, HIDDEN);
      this.sil.instanceMatrix.needsUpdate = true;
      this.freeSil.push(w.slot);
    }
  }

  /** Estourou: a figura some; quase sempre o vidro vem abaixo junto. */
  private trigger(i: number): WatcherEvent | null {
    const w = this.active[i];
    if (!w) return null;
    const s = w.spot;
    this.release(i);
    const shatter = this.rand() < 0.8 && this.brokenCount < MAX_BROKEN;
    if (shatter) {
      // a janela fica quebrada para sempre (e ninguém mais aparece nela)
      this.used.add(s);
      const glassAt = s.ground ? 1.0 : 0;
      tmpV2.copy(s.pos).addScaledVector(s.normal, glassAt);
      this.place(this.broken, this.brokenCount++, tmpV2, s.rotY, 0.02, 0);
      this.shards.burst(tmpV2.clone().addScaledVector(s.normal, 0.1), s.normal, s.ground ? 26 : 40, this.rand);
    }
    return { pos: s.pos.clone().addScaledVector(s.normal, s.ground ? 1.0 : 0.2), shatter };
  }

  private updatePulses(t: number): void {
    this.pulses.forEach((p, i) => {
      const k = Math.max(0, Math.sin(t * p.f + p.ph)) ** 6;
      this.color.copy(p.red ? PULSE_RED : PULSE_WHITE).multiplyScalar(0.08 + k * 0.9);
      this.pulse.setColorAt(i, this.color);
    });
    if (this.pulse.instanceColor) this.pulse.instanceColor.needsUpdate = true;
  }

  dispose(): void {
    this.group.removeFromParent();
    for (const m of [this.sil, this.faces, this.broken, this.pulse, this.shards.mesh]) m.geometry.dispose();
  }
}

/** Cacos de vidro caindo da janela e ficando espalhados no concreto. */
export class GlassShards {
  readonly mesh: THREE.InstancedMesh;
  private readonly p = new Float32Array(MAX_SHARDS * 3);
  private readonly v = new Float32Array(MAX_SHARDS * 3);
  private readonly r = new Float32Array(MAX_SHARDS * 3);
  private readonly w = new Float32Array(MAX_SHARDS * 3);
  private readonly state = new Uint8Array(MAX_SHARDS); // 0 livre, 1 caindo, 2 no chão
  private next = 0;

  constructor() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([-0.07, -0.1, 0, 0.08, -0.06, 0, -0.01, 0.12, 0], 3));
    g.computeVertexNormals();
    this.mesh = new THREE.InstancedMesh(g, SHARD, MAX_SHARDS);
    this.mesh.frustumCulled = false;
    for (let i = 0; i < MAX_SHARDS; i++) this.mesh.setMatrixAt(i, HIDDEN);
  }

  burst(origin: THREE.Vector3, normal: THREE.Vector3, n: number, rand: () => number): void {
    for (let k = 0; k < n; k++) {
      const i = this.next;
      this.next = (this.next + 1) % MAX_SHARDS;
      const o = i * 3;
      this.p[o] = origin.x + (rand() - 0.5) * 1.4;
      this.p[o + 1] = origin.y + (rand() - 0.5) * 1.4;
      this.p[o + 2] = origin.z + (rand() - 0.5) * 1.4;
      const out = 0.8 + rand() * 3.2;
      this.v[o] = normal.x * out + (rand() - 0.5) * 2;
      this.v[o + 1] = rand() * 2.5;
      this.v[o + 2] = normal.z * out + (rand() - 0.5) * 2;
      for (let a = 0; a < 3; a++) {
        this.r[o + a] = rand() * 6;
        this.w[o + a] = (rand() - 0.5) * 22;
      }
      this.state[i] = 1;
    }
  }

  update(dt: number): void {
    let dirty = false;
    for (let i = 0; i < MAX_SHARDS; i++) {
      if (this.state[i] !== 1) continue;
      const o = i * 3;
      this.v[o + 1] = (this.v[o + 1] ?? 0) - 9.8 * dt;
      for (let a = 0; a < 3; a++) {
        this.p[o + a] = (this.p[o + a] ?? 0) + (this.v[o + a] ?? 0) * dt;
        this.r[o + a] = (this.r[o + a] ?? 0) + (this.w[o + a] ?? 0) * dt;
      }
      // não atravessa a fachada nem sai do pátio
      this.p[o] = THREE.MathUtils.clamp(this.p[o] ?? 0, -CX + 0.1, CX - 0.1);
      this.p[o + 2] = THREE.MathUtils.clamp(this.p[o + 2] ?? 0, -CZ + 0.1, CZ - 0.1);
      if ((this.p[o + 1] ?? 0) <= 0.015) {
        this.p[o + 1] = 0.015;
        this.r[o] = -Math.PI / 2;
        this.r[o + 2] = 0;
        this.state[i] = 2;
      }
      tmpQ.setFromEuler(tmpE.set(this.r[o] ?? 0, this.r[o + 1] ?? 0, this.r[o + 2] ?? 0));
      this.mesh.setMatrixAt(i, tmpM.compose(tmpV.set(this.p[o] ?? 0, this.p[o + 1] ?? 0, this.p[o + 2] ?? 0), tmpQ, tmpS.set(1, 1, 1)));
      dirty = true;
    }
    if (dirty) this.mesh.instanceMatrix.needsUpdate = true;
  }
}

// =====================================================================================
// Navegação simples: o anel de corredores (retângulo), as portas corta-fogo e o pátio aberto.

const PERIM = 4 * RING_X + 4 * RING_Z;

function ringPoint(s: number, out: THREE.Vector3): THREE.Vector3 {
  const a = RING_X;
  const b = RING_Z;
  let t = ((s % PERIM) + PERIM) % PERIM;
  if (t < 2 * b) return out.set(a, 0, -b + t);
  t -= 2 * b;
  if (t < 2 * a) return out.set(a - t, 0, b);
  t -= 2 * a;
  if (t < 2 * b) return out.set(-a, 0, b - t);
  t -= 2 * b;
  return out.set(-a + t, 0, -b);
}

function ringParam(x: number, z: number): number {
  const a = RING_X;
  const b = RING_Z;
  const cz = THREE.MathUtils.clamp(z, -b, b);
  const cx = THREE.MathUtils.clamp(x, -a, a);
  const opts: [number, number][] = [
    [Math.abs(x - a), cz + b],
    [Math.abs(z - b), 2 * b + (a - cx)],
    [Math.abs(x + a), 2 * b + 2 * a + (b - cz)],
    [Math.abs(z + b), 4 * b + 2 * a + (cx + a)],
  ];
  opts.sort((p, q) => p[0] - q[0]);
  return opts[0]?.[1] ?? 0;
}

/** Pontos de quina entre dois parâmetros do anel, pelo caminho mais curto. */
function ringPath(s0: number, s1: number): THREE.Vector3[] {
  let d = s1 - s0;
  d = ((d % PERIM) + PERIM) % PERIM;
  const dir = d <= PERIM / 2 ? 1 : -1;
  const len = dir > 0 ? d : PERIM - d;
  const corners = [0, 2 * RING_Z, 2 * RING_Z + 2 * RING_X, 4 * RING_Z + 2 * RING_X];
  const out: THREE.Vector3[] = [];
  const steps: number[] = [];
  for (const c of corners) {
    for (const k of [c, c + PERIM, c - PERIM]) {
      const off = (k - s0) * dir;
      if (off > 0.01 && off < len - 0.01) steps.push(off);
    }
  }
  steps.sort((p, q) => p - q);
  for (const off of steps) out.push(ringPoint(s0 + dir * off, new THREE.Vector3()));
  out.push(ringPoint(s1, new THREE.Vector3()));
  return out;
}

const inCourt = (p: THREE.Vector3): boolean => Math.abs(p.x) < CX - 0.2 && Math.abs(p.z) < CZ - 0.2;

/** Caminho de `from` até `to` pelos corredores e portas (as entidades não atravessam paredes). */
export function route(from: THREE.Vector3, to: THREE.Vector3): THREE.Vector3[] {
  const fromCourt = inCourt(from);
  const toCourt = inCourt(to);
  if (fromCourt && toCourt) return [to.clone()];
  const doorIn = (d: (typeof FIRE_DOORS)[number]) => new THREE.Vector3(d.side * RING_X, 0, d.z);
  const doorOut = (d: (typeof FIRE_DOORS)[number]) => new THREE.Vector3(d.side * (CX - 1.0), 0, d.z);
  // porta mais conveniente: menor distância total aproximada
  const pick = (a: THREE.Vector3, b: THREE.Vector3) => {
    let best = FIRE_DOORS[0];
    let bd = Infinity;
    for (const d of FIRE_DOORS) {
      const c = a.distanceTo(doorIn(d)) + b.distanceTo(doorOut(d));
      if (c < bd) {
        bd = c;
        best = d;
      }
    }
    return best;
  };
  if (!fromCourt && !toCourt) return ringPath(ringParam(from.x, from.z), ringParam(to.x, to.z));
  if (!fromCourt) {
    const d = pick(from, to);
    if (!d) return [to.clone()];
    return [...ringPath(ringParam(from.x, from.z), ringParam(d.side * RING_X, d.z)), doorOut(d), to.clone()];
  }
  const d = pick(to, from);
  if (!d) return [to.clone()];
  return [doorOut(d), doorIn(d), ...ringPath(ringParam(d.side * RING_X, d.z), ringParam(to.x, to.z))];
}

// =====================================================================================

/**
 * Skin-Stealer do Level 188: patrulha devagar o anel de corredores, murmurando imitações abafadas de
 * vozes. Barulho (correr, vidro estourando) o faz atravessar o pátio até o ponto do som; se vê o
 * jogador, revela a postura torta e avança aos trancos.
 */
export class CourtStalker extends Entity {
  readonly kind = 'skinstealer' as const;
  private readonly rig: HumanoidRig;
  private readonly sound: LoopHandle;
  state: 'patrol' | 'investigate' | 'search' | 'reveal' | 'stalk' | 'return' = 'patrol';
  private path: THREE.Vector3[] = [];
  private s: number;
  private dir: 1 | -1;
  private stateTime = 0;
  private lostSight = 0;
  private voice = 3 + Math.random() * 6;
  private sense = 0;
  private sees = false;
  private phase = 0;
  private lastStep = 0;
  private twist = 0;
  private poseClock = 0;
  private readonly head = new THREE.Vector3();

  constructor(s: number, ctx: EntityContext) {
    super(ringPoint(s, new THREE.Vector3()), Infinity);
    this.s = s;
    this.dir = Math.random() < 0.5 ? 1 : -1;
    this.rig = buildSkinStealer();
    initRig(this.rig);
    this.group.add(this.rig.root);
    this.sound = ctx.audio.loop('drone', this.at(1.8));
  }

  /** Ouviu barulho em `pos`: vai até lá (atravessando o pátio se for preciso). */
  hear(pos: THREE.Vector3): void {
    if (this.state === 'stalk' || this.state === 'reveal') return;
    this.path = route(this.position, pos);
    this.state = 'investigate';
    this.stateTime = 0;
  }

  update(dt: number, ctx: EntityContext): void {
    this.age += dt;
    this.stateTime += dt;
    const d = this.distanceToPlayer(ctx);
    this.at(2.05, this.head);
    let moving = 0;

    // sentidos a ~6 Hz (raycast)
    this.sense -= dt;
    if (this.sense <= 0) {
      this.sense = 0.16;
      this.sees = d < 22 && ctx.physics.lineOfSight(this.head, ctx.camera.position, 0.6);
    }
    const lit = this.sees && ctx.flashlight.illuminates(this.head, ctx.camera, ctx.physics, 18);
    const noticed = this.sees && (d < 8 || (d < 18 && (lit || ctx.player.sprinting)) || (this.state === 'investigate' && d < 14));

    if (this.state === 'patrol' || this.state === 'return' || this.state === 'investigate') {
      if (noticed) this.setState('reveal', ctx);
      else {
        if (!this.path.length) {
          if (this.state === 'investigate') this.setState('search', ctx);
          else {
            if (this.state === 'return') this.state = 'patrol';
            this.s = ringParam(this.position.x, this.position.z);
            this.path = ringPath(this.s, this.s + this.dir * (12 + Math.random() * 30));
            if (Math.random() < 0.15) this.dir = this.dir > 0 ? -1 : 1;
          }
        }
        const speed = this.state === 'investigate' ? 1.9 : 1.05;
        moving = this.follow(dt, speed);
      }
      this.voice -= dt;
      if (this.voice <= 0 && d < 30) {
        this.voice = 5 + Math.random() * 8;
        ctx.audio.muffledVoice(this.head, this.state === 'investigate' ? 0.6 : 0.4);
      }
    } else if (this.state === 'search') {
      // parado no lugar do barulho, virando a cabeça
      this.group.rotation.y += Math.sin(this.age * 1.3) * dt * 1.2;
      if (noticed) this.setState('reveal', ctx);
      else if (this.stateTime > 5) this.goBack();
    } else if (this.state === 'reveal') {
      this.faceTowards(ctx.player.position, dt, 6);
      if (this.stateTime > 1.3) this.setState('stalk', ctx);
    } else {
      this.faceTowards(ctx.player.position, dt, 5);
      const burst = Math.sin(this.age * 2.7) > -0.2 ? 1 : 0.05;
      if (this.moveTowards(ctx.player.position, 2.8 * burst, dt, ctx)) moving = burst;
      this.lostSight = this.sees ? 0 : this.lostSight + dt;
      if (d < 1.1) {
        ctx.damage(28, this.position);
        ctx.audio.muffledVoice(this.head, 0.9);
        this.goBack();
      } else if (this.stateTime > 28 || this.lostSight > 6) this.goBack();
    }

    this.pose(dt, moving, ctx);
    const prox = THREE.MathUtils.clamp(1 - d / 16, 0, 1);
    const revealed = this.state === 'reveal' || this.state === 'stalk';
    this.sound.setPosition(this.head);
    this.sound.setGain(prox * (revealed ? 0.6 : 0.12));
  }

  private goBack(): void {
    const s = ringParam(this.position.x, this.position.z);
    this.path = route(this.position, ringPoint(s, new THREE.Vector3()));
    this.state = 'return';
    this.stateTime = 0;
  }

  /** Anda pelo caminho (pontos já livres de paredes). Devolve 1 se andou. */
  private follow(dt: number, speed: number): number {
    const next = this.path[0];
    if (!next) return 0;
    const dx = next.x - this.position.x;
    const dz = next.z - this.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 0.15) {
      this.path.shift();
      return 1;
    }
    const step = Math.min(dist, speed * dt);
    this.position.x += (dx / dist) * step;
    this.position.z += (dz / dist) * step;
    this.faceTowards(next, dt, 5);
    return 1;
  }

  private setState(s: CourtStalker['state'], ctx: EntityContext): void {
    if (s === 'reveal') {
      ctx.vhs.glitch(0.6);
      ctx.vhs.burst(0.25);
      ctx.audio.thud(this.at(1.5), 0.9);
      ctx.audio.muffledVoice(this.head, 0.8);
    }
    this.state = s;
    this.stateTime = 0;
    this.lostSight = 0;
  }

  /** Humano de longe; torto, em "stop-motion", depois de revelado. */
  private pose(dt: number, moving: number, ctx: EntityContext): void {
    const revealed = this.state === 'reveal' || this.state === 'stalk';
    this.twist = THREE.MathUtils.lerp(this.twist, revealed ? 1 : 0.25, 1 - Math.exp(-dt * 3));
    this.poseClock += dt;
    if (!revealed || this.poseClock > 0.11) {
      this.poseClock = 0;
      this.phase += (revealed ? 0.11 : dt) * (revealed ? 6 : 4.2) * moving;
      walkPose(this.rig, this.phase, moving, revealed ? 1 : 0.4);
      const k = this.twist;
      this.rig.head.rotation.set(0.25 * k + (revealed ? (Math.random() - 0.5) * 0.15 : 0), 0, 0.95 * k);
      this.rig.spine.rotation.set(0.45 * k, 0.2 * k, -0.12 * k);
      this.rig.armL.upper.rotation.z = -0.35 * k;
      this.rig.armR.upper.rotation.z = 0.6 * k;
      this.rig.armR.lower.rotation.x = 0.9 * k;
      this.rig.legL.lower.rotation.z = 0.25 * k;
    }
    const stepIdx = Math.floor(this.phase / Math.PI);
    if (stepIdx !== this.lastStep) {
      this.lastStep = stepIdx;
      ctx.audio.thud(this.at(0.1), revealed ? 0.7 : 0.3);
    }
  }

  override dispose(scene: THREE.Scene): void {
    this.sound.stop();
    super.dispose(scene);
  }
}

/** Ponto do anel para nascer um Skin-Stealer longe do jogador. */
export function farRingParam(player: THREE.Vector3, rand: () => number): number {
  const ps = ringParam(player.x, player.z);
  return ps + PERIM * (0.3 + rand() * 0.4);
}

/** Lugar no anel mais perto de um ponto (para "ouvir" barulho dentro dos corredores). */
export function ringDistance(a: THREE.Vector3): number {
  return Math.min(Math.abs(Math.abs(a.x) - RING_X), Math.abs(Math.abs(a.z) - RING_Z));
}
