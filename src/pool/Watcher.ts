import * as THREE from 'three';
import type { Physics } from '@/physics/Physics';
import type { Flashlight } from '@/player/Flashlight';
import { makeWatcherMaterial, WATER_Y } from './poolMaterials';
import type { WatchSpot } from './PoolLevel';

/** Distâncias em que ele aparece (m). */
const MIN_DIST = 14;
const MAX_DIST = 46;
/** Perto disso ele some (não deixa ninguém chegar). */
const FLEE_DIST = 11;
/** Primeira aparição e intervalo entre aparições (s): [mínimo, variação]. */
const FIRST_DELAY: [number, number] = [22, 18];
const COOLDOWN: [number, number] = [35, 50];
/** Quanto tempo aguenta ser encarado antes de sumir (s). */
const STARE: [number, number] = [1.2, 2.2];
/** Fica parado no máximo isso esperando ser visto (s). */
const LINGER: [number, number] = [25, 20];
/** Cone de visão "está olhando para ele" e cone do facho da lanterna (cosseno). */
const VIEW_COS = Math.cos(THREE.MathUtils.degToRad(28));
const BEAM_COS = Math.cos(THREE.MathUtils.degToRad(11));
const HIDDEN_COS = 0.55;
const HEAD_Y = 1.9;

const rand = (r: [number, number]) => r[0] + Math.random() * r[1];

type State = 'hidden' | 'watching' | 'diving' | 'sliding';

export interface WatcherContext {
  readonly camera: THREE.Camera;
  readonly physics: Physics;
  readonly flashlight: Flashlight;
  readonly underwater: boolean;
  spots(): Iterable<WatchSpot>;
  /** Chamado quando some depois de ser visto (som, fita). */
  onVanish(pos: THREE.Vector3, seen: boolean): void;
}

/** Silhueta humanoide esguia, translúcida (água/vapor). */
function buildFigure(mat: THREE.Material): THREE.Group {
  const g = new THREE.Group();
  const add = (geo: THREE.BufferGeometry, x: number, y: number, z: number, rz = 0) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.rotation.z = rz;
    g.add(m);
  };
  const head = new THREE.SphereGeometry(0.11, 14, 12);
  head.scale(1, 1.28, 1.05);
  add(head, 0, 2.0, 0);
  add(new THREE.CapsuleGeometry(0.035, 0.1, 4, 8), 0, 1.82, 0);
  const torso = new THREE.CapsuleGeometry(0.13, 0.62, 6, 12);
  torso.scale(1, 1, 0.6);
  add(torso, 0, 1.42, 0);
  for (const s of [-1, 1]) {
    add(new THREE.CapsuleGeometry(0.035, 0.82, 4, 8), s * 0.19, 1.2, 0, s * 0.06);
    add(new THREE.CapsuleGeometry(0.05, 0.92, 4, 8), s * 0.075, 0.55, 0);
  }
  return g;
}

/**
 * The Watcher / Reflexo Anômalo: nunca ataca. Aparece longe, no fim de um corredor ou numa plataforma,
 * só observando. Se for encarado, iluminado ou se o jogador se aproximar, desliza para trás
 * de uma coluna ou afunda na água sem deixar rastro.
 */
export class Watcher {
  readonly group: THREE.Group;
  private readonly material = makeWatcherMaterial();
  private state: State = 'hidden';
  private timer = rand(FIRST_DELAY);
  private seen = 0;
  private stareLimit = rand(STARE);
  private wasSeen = false;
  private fade = 0;
  private readonly slideDir = new THREE.Vector3();
  private readonly eye = new THREE.Vector3();
  private readonly look = new THREE.Vector3();
  private readonly to = new THREE.Vector3();
  private readonly head = new THREE.Vector3();
  private readonly candidates: WatchSpot[] = [];

  constructor(scene: THREE.Scene) {
    this.group = buildFigure(this.material);
    this.group.visible = false;
    scene.add(this.group);
  }

  get visible(): boolean {
    return this.state !== 'hidden';
  }

  reset(): void {
    this.state = 'hidden';
    this.group.visible = false;
    this.timer = rand(FIRST_DELAY);
  }

  update(dt: number, ctx: WatcherContext): void {
    const { camera } = ctx;
    camera.getWorldPosition(this.eye);
    camera.getWorldDirection(this.look);
    const u = this.material.uniforms;
    switch (this.state) {
      case 'hidden':
        this.timer -= dt;
        if (this.timer <= 0 && !ctx.underwater) {
          if (this.appear(ctx)) this.state = 'watching';
          else this.timer = 3;
        }
        break;
      case 'watching': {
        this.fade = Math.min(1, this.fade + dt * 0.8);
        this.head.copy(this.group.position).setY(this.group.position.y + HEAD_Y * 0.8);
        this.to.copy(this.head).sub(this.eye);
        const dist = this.to.length();
        this.to.divideScalar(dist || 1);
        const facing = this.to.dot(this.look);
        // vira devagar para o jogador
        const want = Math.atan2(this.eye.x - this.group.position.x, this.eye.z - this.group.position.z);
        this.group.rotation.y += Math.atan2(Math.sin(want - this.group.rotation.y), Math.cos(want - this.group.rotation.y)) * Math.min(1, dt * 0.6);
        const los = facing > VIEW_COS && ctx.physics.lineOfSight(this.eye, this.head, 0.4);
        if (los) this.seen += dt;
        const lit = ctx.flashlight.on && facing > BEAM_COS && dist < 32 && los;
        this.timer -= dt;
        if (this.seen > this.stareLimit || lit || dist < FLEE_DIST || (this.timer <= 0 && facing < HIDDEN_COS)) {
          this.wasSeen = this.seen > 0.3 || lit;
          const inWater = this.group.position.y < WATER_Y + 0.05;
          this.state = inWater && Math.random() < 0.6 ? 'diving' : 'sliding';
          // desliza de lado, para longe da linha de visão
          this.slideDir.set(this.to.z, 0, -this.to.x).multiplyScalar(Math.random() < 0.5 ? -1 : 1);
          this.timer = 0;
          ctx.onVanish(this.group.position, this.wasSeen);
        }
        break;
      }
      case 'diving':
        this.timer += dt;
        this.group.position.y -= dt * (0.6 + this.timer * 2.4);
        this.fade = Math.max(0, this.fade - dt * 0.9);
        if (this.timer > 1.3) this.hide();
        break;
      case 'sliding':
        this.timer += dt;
        this.group.position.addScaledVector(this.slideDir, dt * (1.5 + this.timer * 4));
        this.fade = Math.max(0, this.fade - dt * 1.6);
        if (this.timer > 0.8) this.hide();
        break;
    }
    (u.uFade as THREE.IUniform).value = this.fade;
  }

  private hide(): void {
    this.state = 'hidden';
    this.group.visible = false;
    this.timer = rand(COOLDOWN);
  }

  /** Escolhe um ponto distante, com linha de visão, mas fora do olhar atual (para ser "descoberto"). */
  private appear(ctx: WatcherContext): boolean {
    const list = this.candidates;
    list.length = 0;
    for (const s of ctx.spots()) {
      const d = s.pos.distanceTo(this.eye);
      if (d < MIN_DIST || d > MAX_DIST) continue;
      this.to.copy(s.pos).sub(this.eye).normalize();
      if (this.to.dot(this.look) > HIDDEN_COS) continue;
      list.push(s);
    }
    for (let tries = 0; tries < 10 && list.length; tries++) {
      const i = Math.floor(Math.random() * list.length);
      const s = list[i];
      if (!s) continue;
      list.splice(i, 1);
      this.head.copy(s.pos).setY(s.pos.y + HEAD_Y * 0.8);
      if (!ctx.physics.lineOfSight(this.eye, this.head, 0.4)) continue;
      this.group.position.copy(s.pos).setY(s.pos.y + (s.water ? -0.05 : 0));
      this.group.rotation.y = Math.atan2(this.eye.x - s.pos.x, this.eye.z - s.pos.z);
      this.group.visible = true;
      this.fade = 0;
      this.seen = 0;
      this.stareLimit = rand(STARE);
      this.timer = rand(LINGER);
      return true;
    }
    return false;
  }

  dispose(): void {
    this.group.removeFromParent();
  }
}

/** Material do Watcher para pré-compilar. */
export const WATCHER_WARMUP_MATERIAL = makeWatcherMaterial();
