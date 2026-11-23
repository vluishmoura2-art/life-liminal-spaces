import * as THREE from 'three';
import type { Physics } from '@/physics/Physics';
import type { AudioEngine } from '@/audio/AudioEngine';
import { hash3 } from '@/world/rng';
import { CLAY_BEIGE, CLAY_DARK, CLAY_GREY, TOY_BLUE, TOY_RED, TOY_SILVER } from './motionMaterials';
import { CASTLE, type House, type MotionLevel } from './MotionLevel';

/** Quantas andam pelas ruas à noite (fora os guardas do castelo). */
const MAX_NIGHT = 7;
const SPAWN_MIN = 42;
const SPAWN_MAX = 78;
const DESPAWN = 115;
const SPAWN_EVERY_S = 7;
/** Visão e audição (m). A lanterna acesa denuncia o jogador de bem mais longe. */
const VIEW = 24;
const VIEW_FLASHLIGHT = 40;
const VIEW_GUARD = 30;
const FOV_COS = Math.cos(THREE.MathUtils.degToRad(70));
const HEAR_SPRINT = 18;
const HEAR_WALK = 6;
/** Some depois de tanto tempo sem ver o jogador (s). */
const LOSE_S = 7;
const PEEK_S = 12;
const ATTACK_RANGE = 1.15;
const ATTACK_COOLDOWN = 1.4;
const SPEED = { patrol: 1.2, search: 1.9, chase: 3.5, guardChase: 4.7 };
const HEAD_Y = 1.75;

type State = 'patrol' | 'search' | 'chase' | 'peek' | 'crumble';

export interface AnimationContext {
  readonly level: MotionLevel;
  readonly physics: Physics;
  readonly audio: AudioEngine;
  readonly player: THREE.Vector3;
  readonly eye: THREE.Vector3;
  readonly playerMoving: boolean;
  readonly playerSprinting: boolean;
  readonly flashlightOn: boolean;
  readonly playing: boolean;
  readonly night: number;
  damage(amount: number, from: THREE.Vector3): void;
  /** Primeira vez que uma delas vê o jogador nesta perseguição. */
  onSpotted(pos: THREE.Vector3): void;
}

/** Deforma a malha (massinha amassada à mão). */
function lumpy(geo: THREE.BufferGeometry, amount: number, seed: number): THREE.BufferGeometry {
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const n = hash3(Math.round(v.x * 40), Math.round(v.y * 40), Math.round(v.z * 40) + seed) - 0.5;
    const n2 = Math.sin(v.y * 23 + seed) * Math.sin(v.x * 17) * 0.5;
    v.multiplyScalar(1 + (n + n2) * amount);
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  geo.computeVertexNormals();
  return geo;
}

interface Rig {
  root: THREE.Group;
  body: THREE.Group;
  head: THREE.Group;
  armL: THREE.Group;
  armR: THREE.Group;
  legL: THREE.Group;
  legR: THREE.Group;
}

/**
 * Humanoide de massinha/papel machê: rosto derretido com sorriso largo e torto, olhos fundos e escuros,
 * braços compridos demais (um maior que o outro), cabeça caída para o lado.
 * Guardas do castelo: maiores, com elmo, túnica de soldadinho de brinquedo e lança.
 */
export function buildAnimationRig(seed: number, guard = false): Rig {
  const clay = hash3(seed, 1, 3) < 0.5 ? CLAY_GREY : CLAY_BEIGE;
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  const mesh = (geo: THREE.BufferGeometry, mat: THREE.Material, parent: THREE.Object3D, x = 0, y = 0, z = 0) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.castShadow = true;
    parent.add(m);
    return m;
  };
  const torso = lumpy(new THREE.SphereGeometry(1, 14, 12), 0.09, seed);
  torso.scale(0.26, 0.46, 0.19);
  mesh(torso, clay, body, 0, 1.22, 0);
  const hips = lumpy(new THREE.SphereGeometry(1, 12, 10), 0.08, seed + 1);
  hips.scale(0.21, 0.14, 0.16);
  mesh(hips, clay, body, 0, 0.86, 0);

  const head = new THREE.Group();
  head.position.set(0.03, 1.74, 0);
  body.add(head);
  const skull = lumpy(new THREE.SphereGeometry(1, 16, 14), 0.12, seed + 2);
  skull.scale(0.16, 0.2, 0.15);
  mesh(skull, clay, head, 0, 0.1, 0);
  // olhos fundos, desalinhados
  mesh(new THREE.SphereGeometry(0.034, 8, 6), CLAY_DARK, head, -0.06, 0.15, 0.125);
  mesh(new THREE.SphereGeometry(0.03, 8, 6), CLAY_DARK, head, 0.065, 0.12, 0.13);
  // sorriso largo e assimétrico
  const smile = new THREE.TorusGeometry(0.085, 0.014, 6, 18, Math.PI * 1.05);
  smile.rotateZ(Math.PI + 0.25);
  smile.scale(1.25, 0.7, 1);
  mesh(smile, CLAY_DARK, head, 0.012, 0.02, 0.125);

  const limb = (len: number, r: number, s: number) => {
    const g = lumpy(new THREE.CapsuleGeometry(r, len, 4, 8), 0.12, s);
    g.translate(0, -len / 2 - r, 0);
    return g;
  };
  const armL = new THREE.Group();
  armL.position.set(-0.27, 1.56, 0);
  const armR = new THREE.Group();
  armR.position.set(0.27, 1.5, 0);
  body.add(armL, armR);
  mesh(limb(1.02, 0.045, seed + 3), clay, armL);
  mesh(limb(1.18, 0.04, seed + 4), clay, armR);
  const legL = new THREE.Group();
  legL.position.set(-0.1, 0.84, 0);
  const legR = new THREE.Group();
  legR.position.set(0.11, 0.84, 0);
  body.add(legL, legR);
  mesh(limb(0.7, 0.065, seed + 5), clay, legL);
  mesh(limb(0.74, 0.06, seed + 6), clay, legR);

  if (guard) {
    const paint = hash3(seed, 9, 9) < 0.5 ? TOY_RED : TOY_BLUE;
    const tabard = new THREE.BoxGeometry(0.42, 0.62, 0.3);
    mesh(tabard, paint, body, 0, 1.18, 0);
    const helm = new THREE.CylinderGeometry(0.17, 0.17, 0.2, 12);
    mesh(helm, TOY_SILVER, head, 0, 0.2, 0);
    mesh(new THREE.ConeGeometry(0.06, 0.25, 8), TOY_SILVER, head, 0, 0.42, 0);
    const lance = new THREE.CylinderGeometry(0.025, 0.025, 2.8, 6);
    mesh(lance, TOY_SILVER, armR, 0, -1.0, 0.1);
    root.scale.setScalar(1.5);
  }
  return { root, body, head, armL, armR, legL, legR };
}

class Animation {
  readonly rig: Rig;
  /** Posição "real" (a malha só a alcança nos quadros do stop-motion). */
  readonly pos = new THREE.Vector3();
  yaw = 0;
  state: State = 'patrol';
  private readonly target = new THREE.Vector3();
  readonly lastSeen = new THREE.Vector3();
  private readonly home = new THREE.Vector3();
  private stepAcc = 0;
  private readonly frameTime: number;
  private phase = Math.random() * 10;
  private timer = 0;
  private lostFor = 0;
  private attackCd = 0;
  private freeze = 0;
  private stepCount = 0;
  private peekHouse: House | null = null;
  private peekSpot = -1;
  private spottedOnce = false;
  private seeFor = 0;
  private fade = 1;
  readonly wood: boolean;

  constructor(
    scene: THREE.Scene,
    x: number,
    y: number,
    z: number,
    readonly guard: boolean,
    readonly leader: Animation | null,
    seed: number,
  ) {
    this.rig = buildAnimationRig(seed, guard);
    this.pos.set(x, y, z);
    this.home.copy(this.pos);
    this.target.copy(this.pos);
    // cada uma "roda" a uma taxa entre 8 e 12 quadros por segundo
    this.frameTime = 1 / (8 + Math.floor(hash3(seed, 4, 2) * 5));
    this.wood = hash3(seed, 7, 1) < 0.45;
    this.yaw = Math.random() * Math.PI * 2;
    this.snap();
    scene.add(this.rig.root);
  }

  get gone(): boolean {
    return this.state === 'crumble' && this.fade <= 0;
  }

  dispose(): void {
    this.rig.root.removeFromParent();
  }

  /** Amanheceu: desmorona para dentro do chão. */
  crumble(): void {
    if (this.state !== 'crumble') {
      this.state = 'crumble';
      this.timer = 0;
    }
  }

  update(dt: number, ctx: AnimationContext): void {
    this.stepAcc += dt;
    this.attackCd -= dt;
    if (this.stepAcc < this.frameTime) return;
    const step = this.stepAcc;
    this.stepAcc = 0;
    this.think(step, ctx);
    this.snap();
  }

  /** Um quadro de stop-motion: posição nova + pose nova + o "fervilhar" da massinha. */
  private snap(): void {
    const r = this.rig;
    r.root.position.copy(this.pos);
    r.root.rotation.y = this.yaw + (Math.random() - 0.5) * 0.06;
    const moving = this.state !== 'peek' && this.freeze <= 0 && this.state !== 'crumble';
    const swing = moving ? Math.sin(this.phase) : 0;
    const j = () => (Math.random() - 0.5) * 0.12;
    r.legL.rotation.x = swing * 0.7 + j();
    r.legR.rotation.x = -swing * 0.7 + j();
    const chase = this.state === 'chase';
    r.armL.rotation.x = -swing * 0.5 + (chase ? -0.9 : 0) + j();
    r.armR.rotation.x = swing * 0.5 + (chase ? -1.1 : 0) + j();
    r.armL.rotation.z = -0.1 + j();
    r.armR.rotation.z = 0.12 + j();
    r.head.rotation.z = 0.38 + j() * 2;
    r.head.rotation.x = (this.state === 'peek' ? 0.25 : 0) + j();
    r.body.rotation.x = (chase ? 0.25 : 0.04) + j() * 0.5;
    const boil = 1 + (Math.random() - 0.5) * 0.035;
    r.body.scale.set(boil, 1 + (Math.random() - 0.5) * 0.03, boil);
    if (this.state === 'crumble') {
      r.root.position.y -= (1 - this.fade) * 1.6;
      r.body.scale.y *= this.fade;
    }
  }

  private think(dt: number, ctx: AnimationContext): void {
    const { level, player } = ctx;
    if (this.state === 'crumble') {
      this.timer += dt;
      this.fade = Math.max(0, 1 - this.timer / 2.2);
      return;
    }
    const dx = player.x - this.pos.x;
    const dz = player.z - this.pos.z;
    const dist = Math.hypot(dx, dz);
    const sees = ctx.playing && this.canSee(ctx, dist, dx, dz);
    const playerHouse = level.houseAt(player.x, player.z);
    const myHouse = level.houseAt(this.pos.x, this.pos.z);
    let hears = false;
    if (ctx.playing && ctx.playerMoving) {
      const range = (ctx.playerSprinting ? HEAR_SPRINT : HEAR_WALK) * (playerHouse && playerHouse !== myHouse ? 0.5 : 1);
      hears = dist < range;
    }
    if (sees) {
      this.seeFor += dt;
      this.lastSeen.copy(player);
      this.lostFor = 0;
    } else {
      this.seeFor = 0;
      this.lostFor += dt;
    }

    switch (this.state) {
      case 'patrol':
        if (sees) this.startChase(ctx);
        else if (hears) this.investigate(player);
        else this.patrol(dt);
        break;
      case 'search':
        if (sees) this.startChase(ctx);
        else {
          if (hears) this.target.copy(player);
          if (this.horizontalTo(this.target) < 1.2) {
            this.timer -= dt;
            if (this.timer <= 0) {
              if (playerHouse && Math.hypot(playerHouse.doorOut.x - this.pos.x, playerHouse.doorOut.z - this.pos.z) < 25) this.peek(playerHouse, ctx);
              else this.state = 'patrol';
            }
          }
        }
        break;
      case 'chase':
        if (this.lostFor > LOSE_S) {
          this.spottedOnce = false;
          if (playerHouse) this.peek(playerHouse, ctx);
          else this.investigate(this.lastSeen);
          break;
        }
        // jogador dentro de uma casa e ela do lado de fora: entra pela porta
        if (playerHouse && myHouse !== playerHouse) {
          const out = playerHouse.doorOut;
          this.target.copy(this.horizontalTo(out) < 1.3 ? playerHouse.doorIn : out);
        } else this.target.copy(sees ? player : this.lastSeen);
        if (dist < ATTACK_RANGE && Math.abs(player.y - this.pos.y) < 1.4 && this.attackCd <= 0 && ctx.playing) {
          this.attackCd = ATTACK_COOLDOWN;
          ctx.damage(this.guard ? 32 : 24, this.pos);
          this.freeze = 0.35;
        }
        break;
      case 'peek': {
        this.timer -= dt;
        const house = this.peekHouse;
        const spot = house?.peeks[this.peekSpot];
        if (house && spot) {
          if (this.horizontalTo(spot.pos) < 0.5) {
            // encostada na janela, olhando para dentro
            const c = new THREE.Vector3((house.x0 + house.x1) / 2, 0, (house.z0 + house.z1) / 2);
            this.yaw = Math.atan2(c.x - this.pos.x, c.z - this.pos.z);
            this.target.copy(this.pos);
          } else this.target.copy(spot.pos);
        }
        if (sees && this.seeFor > 1.0) this.startChase(ctx);
        else if (this.timer <= 0) {
          // tenta a janela seguinte, ou desiste
          if (house && Math.random() < 0.5) this.peek(house, ctx);
          else this.state = 'patrol';
        }
        break;
      }
    }
    this.move(dt, ctx);
  }

  private canSee(ctx: AnimationContext, dist: number, dx: number, dz: number): boolean {
    const range = this.guard ? VIEW_GUARD : ctx.flashlightOn ? VIEW_FLASHLIGHT : VIEW;
    if (dist > range * (0.4 + 0.6 * Math.max(ctx.night, this.guard ? 1 : 0))) return false;
    if (dist > 2.5) {
      const fx = Math.sin(this.yaw);
      const fz = Math.cos(this.yaw);
      if ((fx * dx + fz * dz) / dist < FOV_COS) return false;
    }
    const head = new THREE.Vector3(this.pos.x, this.pos.y + HEAD_Y * (this.guard ? 1.5 : 1), this.pos.z);
    return seeThrough(ctx.physics, ctx.level, head, ctx.eye);
  }

  private startChase(ctx: AnimationContext): void {
    this.state = 'chase';
    this.lostFor = 0;
    if (!this.spottedOnce) {
      this.spottedOnce = true;
      ctx.onSpotted(this.pos);
    }
  }

  private investigate(at: THREE.Vector3): void {
    this.state = 'search';
    this.target.copy(at);
    this.timer = 3;
  }

  private peek(house: House, ctx: AnimationContext): void {
    this.state = 'peek';
    this.peekHouse = house;
    // a janela mais perto de onde o jogador está
    let best = 0;
    let bd = Infinity;
    house.peeks.forEach((p, i) => {
      const d = p.pos.distanceToSquared(ctx.player) + Math.random() * 6;
      if (d < bd) {
        bd = d;
        best = i;
      }
    });
    this.peekSpot = best;
    this.timer = PEEK_S;
  }

  private patrol(dt: number): void {
    if (this.leader && this.leader.state !== 'crumble') {
      // segue o líder do grupo, um pouco atrás e ao lado
      this.target.set(this.leader.pos.x + Math.sin(this.leader.yaw + 2.4) * 2.2, 0, this.leader.pos.z + Math.cos(this.leader.yaw + 2.4) * 2.2);
      if (this.leader.state === 'chase') {
        // o grupo corre junto, atrás de onde o líder viu o jogador
        this.state = 'chase';
        this.lastSeen.copy(this.leader.lastSeen);
        this.lostFor = 0;
      }
      return;
    }
    this.timer -= dt;
    if (this.horizontalTo(this.target) < 1.5 || this.timer <= 0) {
      const a = Math.random() * Math.PI * 2;
      const r = this.guard ? 6 + Math.random() * 10 : 12 + Math.random() * 22;
      const base = this.guard ? this.home : this.pos;
      this.target.set(base.x + Math.cos(a) * r, 0, base.z + Math.sin(a) * r);
      this.timer = 12 + Math.random() * 10;
      if (Math.random() < 0.3) this.freeze = 1 + Math.random() * 2.5; // para e fica olhando o nada
    }
  }

  private horizontalTo(p: THREE.Vector3): number {
    return Math.hypot(p.x - this.pos.x, p.z - this.pos.z);
  }

  /** Anda em direção ao alvo desviando de paredes; movimentos bruscos e imprevisíveis na perseguição. */
  private move(dt: number, ctx: AnimationContext): void {
    if (this.freeze > 0) {
      this.freeze -= dt;
      return;
    }
    const dx = this.target.x - this.pos.x;
    const dz = this.target.z - this.pos.z;
    const d = Math.hypot(dx, dz);
    if (d < 0.25) return;
    let speed = this.state === 'chase' ? (this.guard ? SPEED.guardChase : SPEED.chase) : this.state === 'search' ? SPEED.search : SPEED.patrol;
    if (this.state === 'chase') {
      speed *= 0.5 + Math.random() * 1.3;
      if (Math.random() < 0.06) this.freeze = 0.25 + Math.random() * 0.4;
    }
    const want = Math.atan2(dx, dz);
    let chosen: number | null = null;
    for (const off of [0, 0.6, -0.6, 1.2, -1.2, 1.9, -1.9]) {
      const a = want + off;
      if (this.free(ctx, a, Math.min(1.0, d))) {
        chosen = a;
        break;
      }
    }
    if (chosen === null) {
      this.yaw += Math.PI * (0.5 + Math.random());
      return;
    }
    // vira "aos trancos" (sem interpolar: é stop-motion)
    this.yaw = chosen;
    const len = Math.min(d, speed * dt);
    this.pos.x += Math.sin(chosen) * len;
    this.pos.z += Math.cos(chosen) * len;
    const inHouse = ctx.level.houseAt(this.pos.x, this.pos.z);
    this.pos.y = ctx.level.heightAt(this.pos.x, this.pos.z) + (inHouse ? 0.15 : 0);
    this.phase += len * 3.2;
    this.stepCount++;
    if (this.stepCount % 2 === 0) ctx.audio.clayStep(this.pos, this.wood, this.state === 'chase' ? 1.3 : 0.8);
  }

  private free(ctx: AnimationContext, a: number, dist: number): boolean {
    const o = { x: this.pos.x, y: this.pos.y + 0.9, z: this.pos.z };
    const hit = ctx.physics.castRay(o, { x: Math.sin(a), y: 0, z: Math.cos(a) }, dist + 0.35);
    return !hit;
  }
}

/** Linha de visão que atravessa vidros de janela. */
export function seeThrough(physics: Physics, level: MotionLevel, from: THREE.Vector3, to: THREE.Vector3): boolean {
  const o = { x: from.x, y: from.y, z: from.z };
  const dir = { x: to.x - from.x, y: to.y - from.y, z: to.z - from.z };
  let left = Math.hypot(dir.x, dir.y, dir.z);
  if (left < 1e-3) return true;
  dir.x /= left;
  dir.y /= left;
  dir.z /= left;
  for (let k = 0; k < 4; k++) {
    const hit = physics.castRay(o, dir, left);
    if (!hit || hit.distance >= left - 0.3) return true;
    if (!level.windowColliders.has(hit.collider.handle)) return false;
    const adv = hit.distance + 0.08;
    o.x += dir.x * adv;
    o.y += dir.y * adv;
    o.z += dir.z * adv;
    left -= adv;
  }
  return false;
}

/**
 * Nascimento e fim das Animations: grupos de 2–3 patrulhando as ruas à noite (desmoronam ao amanhecer)
 * e os guardas do castelo, sempre de vigia lá dentro.
 */
export class AnimationDirector {
  private readonly list: Animation[] = [];
  private spawnTimer = 3;
  private guardsUp = false;
  private seed = Math.floor(Math.random() * 1e6);

  constructor(private readonly scene: THREE.Scene) {}

  get count(): number {
    return this.list.length;
  }

  clear(): void {
    for (const a of this.list) a.dispose();
    this.list.length = 0;
    this.guardsUp = false;
  }

  update(dt: number, ctx: AnimationContext): void {
    const night = ctx.night > 0.75;
    // amanhecer: todas as da rua desmoronam
    if (ctx.night < 0.4) for (const a of this.list) if (!a.guard) a.crumble();
    if (night) {
      this.spawnTimer -= dt;
      const street = this.list.filter((a) => !a.guard && a.state !== 'crumble').length;
      if (this.spawnTimer <= 0 && street < MAX_NIGHT) {
        this.spawnTimer = SPAWN_EVERY_S;
        this.spawnGroup(ctx);
      }
    }
    // guardas do castelo
    const nearCastle = Math.hypot(ctx.player.x - CASTLE.x, ctx.player.z - CASTLE.z) < 150;
    if (nearCastle && !this.guardsUp) this.spawnGuards();
    if (!nearCastle && this.guardsUp) {
      for (const a of this.list) if (a.guard) a.dispose();
      this.list.splice(0, this.list.length, ...this.list.filter((a) => !a.guard));
      this.guardsUp = false;
    }
    for (const a of this.list) a.update(dt, ctx);
    for (let i = this.list.length - 1; i >= 0; i--) {
      const a = this.list[i];
      if (!a) continue;
      const far = !a.guard && Math.hypot(a.pos.x - ctx.player.x, a.pos.z - ctx.player.z) > DESPAWN;
      if (a.gone || far) {
        a.dispose();
        this.list.splice(i, 1);
      }
    }
  }

  private spawnGroup(ctx: AnimationContext): void {
    const { level, player } = ctx;
    for (let tries = 0; tries < 12; tries++) {
      const a = Math.random() * Math.PI * 2;
      const r = SPAWN_MIN + Math.random() * (SPAWN_MAX - SPAWN_MIN);
      const x = player.x + Math.cos(a) * r;
      const z = player.z + Math.sin(a) * r;
      if (level.houseAt(x, z) || Math.hypot(x - CASTLE.x, z - CASTLE.z) < 70) continue;
      const n = 2 + (Math.random() < 0.4 ? 1 : 0);
      let leader: Animation | null = null;
      for (let k = 0; k < n; k++) {
        const px = x + (k ? (Math.random() - 0.5) * 3 : 0);
        const pz = z + (k ? (Math.random() - 0.5) * 3 : 0);
        const anim = new Animation(this.scene, px, level.heightAt(px, pz), pz, false, leader, this.seed++);
        leader ??= anim;
        this.list.push(anim);
      }
      return;
    }
  }

  private spawnGuards(): void {
    this.guardsUp = true;
    const { x, y, z } = CASTLE;
    for (const [dx, dz] of [
      [-12, 32],
      [12, 30],
      [-6, 10],
      [6, 0],
      [0, -14],
    ] as const)
      this.list.push(new Animation(this.scene, x + dx, y, z + dz, true, null, this.seed++));
  }
}
