import * as THREE from 'three';
import type { LoopHandle } from '@/audio/AudioEngine';
import { Entity, type EntityContext } from './Entity';
import { buildDeathmoth, buildFaceling, buildHound, buildSkinStealer, buildSmiler, type HoundRig, type HumanoidRig, type MothRig } from './models';

const tmp = new THREE.Vector3();
/** Vetores de rascunho reutilizados (nada de `new` dentro do update). */
const scratchHead = new THREE.Vector3();
const DOWN_OFFSET = new THREE.Vector3(0, -0.15, 0);

/** Ciclo de caminhada humano. `stiff` deixa os movimentos travados/antinaturais. */
export function walkPose(rig: HumanoidRig, phase: number, amount: number, stiff = 0): void {
  const s = Math.sin(phase);
  const q = (v: number) => (stiff > 0 ? Math.round(v * 4) / 4 : v); // poses "em degraus"
  rig.legL.upper.rotation.x = q(s * 0.45 * amount);
  rig.legR.upper.rotation.x = q(-s * 0.45 * amount);
  rig.legL.lower.rotation.x = q(Math.max(0, -Math.cos(phase)) * 0.7 * amount);
  rig.legR.lower.rotation.x = q(Math.max(0, Math.cos(phase)) * 0.7 * amount);
  rig.armL.upper.rotation.x = q(-s * 0.35 * amount * (1 - stiff));
  rig.armR.upper.rotation.x = q(s * 0.35 * amount * (1 - stiff));
  rig.armL.lower.rotation.x = -0.15 * amount;
  rig.armR.lower.rotation.x = -0.15 * amount;
  rig.hips.position.y = rig.hips.userData.baseY + Math.abs(Math.cos(phase)) * 0.025 * amount;
}

export function initRig(rig: HumanoidRig): void {
  rig.hips.userData.baseY = rig.hips.position.y;
}

// =====================================================================================
/** Facelings: param nas sombras observando; andam devagar e em silêncio quando ninguém olha. */
export class Faceling extends Entity {
  readonly kind = 'faceling' as const;
  private readonly rig: HumanoidRig;
  private state: 'watch' | 'walk' | 'leave' = 'watch';
  private readonly target = new THREE.Vector3();
  private phase = 0;
  private litTime = 0;
  private tilt = 0;

  constructor(pos: THREE.Vector3, rand: () => number, child = false) {
    super(pos, 50 + rand() * 60);
    this.rig = buildFaceling(rand, child);
    initRig(this.rig);
    this.group.add(this.rig.root);
  }

  update(dt: number, ctx: EntityContext): void {
    this.age += dt;
    this.life -= dt;
    const d = this.distanceToPlayer(ctx);
    const seen = this.isSeen(ctx, 1.6);
    const lit = ctx.flashlight.illuminates(this.at(1.4), ctx.camera, ctx.physics, 20);
    this.litTime = lit ? this.litTime + dt : Math.max(0, this.litTime - dt * 0.5);

    if (this.life <= 0 || d < 4 || this.litTime > 3) this.state = 'leave';
    let moving = 0;
    if (this.state === 'watch') {
      this.faceTowards(ctx.player.position, dt, 1.2);
      if (!seen && this.age > 5 && Math.random() < dt * 0.12) {
        // Aproxima um pouco enquanto ninguém olha
        tmp.copy(ctx.player.position).sub(this.position).setY(0);
        const len = tmp.length();
        this.target.copy(this.position).addScaledVector(tmp.normalize(), Math.min(6, Math.max(0, len - 7)));
        this.state = 'walk';
      }
    } else if (this.state === 'walk') {
      if (seen) this.state = 'watch';
      else {
        this.faceTowards(this.target, dt, 3);
        const ok = this.moveTowards(this.target, 0.8, dt, ctx);
        moving = 1;
        if (!ok || this.position.distanceTo(this.target) < 0.3) this.state = 'watch';
      }
    } else {
      // Some no instante em que sai do quadro; se ainda está sendo visto, vira de costas e anda
      if (!seen) {
        this.alive = false;
        return;
      }
      tmp.copy(this.position).sub(ctx.player.position).setY(0).normalize().multiplyScalar(5).add(this.position);
      this.faceTowards(tmp, dt, 2);
      if (d > 4) moving = this.moveTowards(tmp, 0.7, dt, ctx) ? 1 : 0;
    }

    this.phase += dt * 4.5 * moving;
    walkPose(this.rig, this.phase, moving);
    // A cabeça lisa acompanha o jogador e inclina devagar quando é observada
    const rel = Math.atan2(ctx.player.position.x - this.position.x, ctx.player.position.z - this.position.z) - this.group.rotation.y;
    this.rig.head.rotation.y = THREE.MathUtils.clamp(Math.atan2(Math.sin(rel), Math.cos(rel)), -1.1, 1.1);
    this.tilt = THREE.MathUtils.lerp(this.tilt, seen && this.state === 'watch' ? 0.35 : 0, dt * 0.6);
    this.rig.head.rotation.z = this.tilt;
  }
}

// =====================================================================================
/** Smilers: invisíveis no breu, exceto olhos e sorriso. Luz direta ou correria os provocam. */
export class Smiler extends Entity {
  readonly kind = 'smiler' as const;
  private readonly sprite: THREE.Sprite;
  private readonly sound: LoopHandle;
  private state: 'lurk' | 'charge' | 'fade' = 'lurk';
  private opacity = 0;
  private provoke = 0;
  private chargeTime = 0;
  private blink = 0;

  constructor(pos: THREE.Vector3, ctx: EntityContext) {
    super(pos, 40 + Math.random() * 40);
    this.sprite = buildSmiler();
    this.sprite.position.y = 1.55 + Math.random() * 0.4;
    this.group.add(this.sprite);
    this.sound = ctx.audio.loop('static', this.at(1.6));
  }

  update(dt: number, ctx: EntityContext): void {
    this.age += dt;
    this.life -= dt;
    const head = this.at(this.sprite.position.y, scratchHead);
    const dark = ctx.lights.illuminance(head) < 0.12;
    const d = this.distanceToPlayer(ctx);
    const lit = ctx.flashlight.illuminates(head, ctx.camera, ctx.physics, 22);
    const seen = this.isSeen(ctx, this.sprite.position.y);
    const gaze = seen ? this.gazeAmount(ctx, this.sprite.position.y) : 0;

    if (this.state === 'lurk') {
      if (!dark || (this.life <= 0 && !seen)) this.state = 'fade';
      this.provoke += lit ? dt * 1.6 : 0;
      if (ctx.player.sprinting && d < 12) this.provoke += dt * 0.7;
      this.provoke = Math.max(0, this.provoke - dt * 0.25);
      if (this.provoke > 0.9) {
        this.state = 'charge';
        ctx.audio.screech(head);
        ctx.vhs.glitch(0.7);
      } else if (!seen && d > 5) {
        // Chega mais perto só quando não está sendo olhado
        this.moveTowards(ctx.player.position, 0.6, dt, ctx);
      }
    } else if (this.state === 'charge') {
      this.chargeTime += dt;
      tmp.copy(ctx.player.position);
      this.moveTowards(tmp, 8, dt, ctx, 0.2);
      if (d < 0.9) {
        ctx.damage(30, this.position);
        ctx.vhs.burst(1);
        ctx.audio.staticBurst(1.2, 1.4);
        this.alive = false;
        return;
      }
      if (this.chargeTime > 4) this.state = 'fade';
    }

    const want = this.state === 'fade' ? 0 : dark || lit ? 1 : 0;
    this.opacity = THREE.MathUtils.lerp(this.opacity, want, 1 - Math.exp(-dt * (want ? 2 : 4)));
    if (this.state === 'fade' && this.opacity < 0.02) {
      this.alive = false;
      return;
    }

    // Piscadas e um tremido de imagem que lembra interferência
    this.blink -= dt;
    if (this.blink < -0.12) this.blink = 2 + Math.random() * 5;
    const eyesOpen = this.blink > 0 ? 1 : 0.15;
    const mat = this.sprite.material;
    mat.opacity = this.opacity * (0.8 + Math.random() * 0.2) * (lit ? 1.4 : 1);
    const grow = this.state === 'charge' ? 1 + this.chargeTime * 0.6 : 1;
    this.sprite.scale.set(1.6 * grow, 0.8 * grow * (0.6 + 0.4 * eyesOpen), 1);
    this.sprite.position.y += Math.sin(this.age * 1.3) * 0.0015;

    // Olhar para ele distorce a gravação
    const prox = THREE.MathUtils.clamp(1 - d / 18, 0, 1);
    ctx.vhs.staticTarget += this.opacity * (gaze * 0.22 + prox * 0.1 + (this.state === 'charge' ? 0.45 : 0));
    this.sound.setPosition(head);
    this.sound.setGain(this.opacity * (0.12 + prox * 0.35) * (this.state === 'charge' ? 2.5 : 1));
  }

  override dispose(scene: THREE.Scene): void {
    this.sound.stop();
    super.dispose(scene);
  }
}

// =====================================================================================
/** Hounds: rondam agachados, rosnam baixo; luz na cara os faz disparar de quatro pelo concreto. */
export class Hound extends Entity {
  readonly kind = 'hound' as const;
  private readonly rig: HoundRig;
  private readonly sound: LoopHandle;
  private state: 'prowl' | 'charge' | 'retreat' = 'prowl';
  private readonly target = new THREE.Vector3();
  private retarget = 0;
  private lit = 0;
  private lostSight = 0;
  private retreatTime = 0;
  private gait = 0;
  private speed = 0;

  constructor(pos: THREE.Vector3, ctx: EntityContext) {
    super(pos, 60 + Math.random() * 40);
    this.rig = buildHound();
    this.group.add(this.rig.root);
    this.sound = ctx.audio.loop('growl', this.at(0.7));
  }

  update(dt: number, ctx: EntityContext): void {
    this.age += dt;
    this.life -= dt;
    const d = this.distanceToPlayer(ctx);
    const headPos = this.at(0.75, scratchHead);
    const litNow = ctx.flashlight.illuminates(headPos, ctx.camera, ctx.physics, 20);
    this.lit = litNow ? this.lit + dt : Math.max(0, this.lit - dt);
    let want = 0;

    if (this.state === 'prowl') {
      this.retarget -= dt;
      if (this.retarget <= 0) {
        // Circula o jogador a uma distância "segura" de 9–15 m
        const a = Math.atan2(this.position.x - ctx.player.position.x, this.position.z - ctx.player.position.z) + (Math.random() - 0.5) * 1.2;
        const r = 9 + Math.random() * 6;
        this.target.set(ctx.player.position.x + Math.sin(a) * r, 0, ctx.player.position.z + Math.cos(a) * r);
        this.retarget = 3 + Math.random() * 3;
      }
      want = 1.3;
      this.faceTowards(this.target, dt, 3);
      if (!this.moveTowards(this.target, want, dt, ctx, 0.6)) this.retarget = 0;
      if (this.lit > 0.35 || d < 4.5) {
        this.state = 'charge';
        ctx.audio.screech(headPos, true);
        ctx.vhs.glitch(0.4);
        ctx.flashlight.stutter(0.4);
      }
      if (this.life <= 0) this.state = 'retreat';
    } else if (this.state === 'charge') {
      want = 7.2;
      this.faceTowards(ctx.player.position, dt, 8);
      const sees = ctx.physics.lineOfSight(headPos, ctx.camera.position);
      this.lostSight = sees ? 0 : this.lostSight + dt;
      if (!this.moveTowards(ctx.player.position, want, dt, ctx, 0.5)) want = 0;
      if (d < 1.2) {
        ctx.damage(22, this.position);
        this.state = 'retreat';
        this.retreatTime = 5;
      } else if (this.lostSight > 4) this.state = 'prowl';
    } else {
      this.retreatTime -= dt;
      want = 6;
      tmp.copy(this.position).sub(ctx.player.position).setY(0).normalize().multiplyScalar(6).add(this.position);
      this.faceTowards(tmp, dt, 6);
      this.moveTowards(tmp, want, dt, ctx, 0.5);
      if (this.retreatTime <= 0 && !this.isSeen(ctx, 0.7)) {
        this.alive = false;
        return;
      }
    }

    // Andar quadrúpede: diagonais em fase, corpo ondulando; correndo o corpo abaixa
    this.speed = THREE.MathUtils.lerp(this.speed, want, 1 - Math.exp(-dt * 5));
    this.gait += dt * (2 + this.speed * 2.2);
    const run = THREE.MathUtils.clamp(this.speed / 7, 0, 1);
    const amp = 0.25 + run * 0.45;
    this.rig.legs.forEach((l, i) => {
      const ph = this.gait + (i === 0 || i === 3 ? 0 : Math.PI);
      const front = i < 2;
      l.upper.rotation.x = (front ? 0.5 : -0.6) + Math.sin(ph) * amp;
      l.lower.rotation.x = (front ? -1.1 : 1.2) + Math.max(0, Math.cos(ph)) * amp * (front ? -1 : 1);
    });
    this.rig.body.position.y = 0.72 - run * 0.18 + Math.abs(Math.sin(this.gait)) * 0.03;
    this.rig.body.rotation.z = Math.sin(this.gait) * 0.05;
    this.rig.head.rotation.y = Math.sin(this.age * 0.7) * 0.3 * (1 - run);
    this.rig.head.rotation.x = 0.25 + Math.sin(this.age * 2.3) * 0.05;

    const prox = THREE.MathUtils.clamp(1 - d / 16, 0, 1);
    this.sound.setPosition(headPos);
    this.sound.setGain(this.state === 'charge' ? 0.9 : prox * 0.5);
  }

  override dispose(scene: THREE.Scene): void {
    this.sound.stop();
    super.dispose(scene);
  }
}

// =====================================================================================
/** Skin-Stealers: de longe imitam uma pessoa andando; de perto/iluminados revelam a postura torta. */
export class SkinStealer extends Entity {
  readonly kind = 'skinstealer' as const;
  private readonly rig: HumanoidRig;
  private readonly sound: LoopHandle;
  private state: 'mimic' | 'reveal' | 'stalk' | 'leave' = 'mimic';
  private readonly target = new THREE.Vector3();
  private retarget = 0;
  private phase = 0;
  private stateTime = 0;
  private lostSight = 0;
  private lastStep = 0;
  private twist = 0;
  private poseClock = 0;

  constructor(pos: THREE.Vector3, ctx: EntityContext) {
    super(pos, 70 + Math.random() * 40);
    this.rig = buildSkinStealer();
    initRig(this.rig);
    this.group.add(this.rig.root);
    this.sound = ctx.audio.loop('drone', this.at(1.8));
  }

  update(dt: number, ctx: EntityContext): void {
    this.age += dt;
    this.life -= dt;
    this.stateTime += dt;
    const d = this.distanceToPlayer(ctx);
    const head = this.at(2.1, scratchHead);
    const lit = ctx.flashlight.illuminates(head, ctx.camera, ctx.physics, 16);
    let moving = 0;

    if (this.state === 'mimic') {
      this.retarget -= dt;
      if (this.retarget <= 0) {
        const a = Math.random() * Math.PI * 2;
        this.target.set(this.position.x + Math.sin(a) * 8, 0, this.position.z + Math.cos(a) * 8);
        this.retarget = 5 + Math.random() * 5;
      }
      this.faceTowards(this.target, dt, 2);
      if (this.moveTowards(this.target, 1.15, dt, ctx)) moving = 1;
      else this.retarget = 0;
      if ((lit && d < 10) || d < 5) this.setState('reveal', ctx);
      if (this.life <= 0) this.setState('leave', ctx);
    } else if (this.state === 'reveal') {
      // Trava, vira a cabeça torta para a câmera e "se desmonta"
      this.faceTowards(ctx.player.position, dt, 6);
      if (this.stateTime > 1.6) this.setState('stalk', ctx);
    } else if (this.state === 'stalk') {
      this.faceTowards(ctx.player.position, dt, 5);
      // Avança aos trancos: arrancadas curtas e paradas súbitas
      const burst = Math.sin(this.age * 2.7) > -0.2 ? 1 : 0.05;
      if (this.moveTowards(ctx.player.position, 2.7 * burst, dt, ctx)) moving = burst;
      const sees = ctx.physics.lineOfSight(head, ctx.camera.position);
      this.lostSight = sees ? 0 : this.lostSight + dt;
      if (d < 1.1) {
        ctx.damage(28, this.position);
        this.setState('leave', ctx);
      } else if (this.stateTime > 25 || this.lostSight > 8) this.setState('leave', ctx);
    } else {
      tmp.copy(this.position).sub(ctx.player.position).setY(0).normalize().multiplyScalar(6).add(this.position);
      this.faceTowards(tmp, dt, 3);
      if (this.moveTowards(tmp, 1.6, dt, ctx)) moving = 1;
      if (!this.isSeen(ctx, 1.8) && this.stateTime > 2) {
        this.alive = false;
        return;
      }
    }

    // Pose: humana na imitação; torta e "em stop-motion" depois de revelado
    const revealed = this.state === 'reveal' || this.state === 'stalk';
    this.twist = THREE.MathUtils.lerp(this.twist, revealed ? 1 : 0, 1 - Math.exp(-dt * 3));
    this.poseClock += dt;
    if (!revealed || this.poseClock > 0.11) {
      this.poseClock = 0;
      this.phase += (revealed ? 0.11 : dt) * (revealed ? 6 : 4.2) * moving;
      walkPose(this.rig, this.phase, moving, revealed ? 1 : 0);
      const k = this.twist;
      this.rig.head.rotation.set(0.25 * k + (revealed ? (Math.random() - 0.5) * 0.15 : 0), 0, 0.95 * k);
      this.rig.spine.rotation.set(0.45 * k, 0.2 * k, -0.12 * k);
      this.rig.armL.upper.rotation.z = -0.35 * k;
      this.rig.armR.upper.rotation.z = 0.6 * k;
      this.rig.armR.lower.rotation.x = 0.9 * k; // cotovelo dobrando para o lado errado
      this.rig.legL.lower.rotation.z = 0.25 * k;
    }

    // Passos pesados e estalos de articulação
    const stepIdx = Math.floor(this.phase / Math.PI);
    if (stepIdx !== this.lastStep) {
      this.lastStep = stepIdx;
      ctx.audio.thud(this.at(0.1), revealed ? 0.7 : 0.35);
    }
    const prox = THREE.MathUtils.clamp(1 - d / 14, 0, 1);
    this.sound.setPosition(head);
    this.sound.setGain(prox * (revealed ? 0.6 : 0.15));
  }

  private setState(s: SkinStealer['state'], ctx: EntityContext): void {
    if (s === 'reveal') {
      ctx.vhs.glitch(0.6);
      ctx.vhs.burst(0.25);
      ctx.audio.thud(this.at(1.5), 0.9);
    }
    this.state = s;
    this.stateTime = 0;
  }

  override dispose(scene: THREE.Scene): void {
    this.sound.stop();
    super.dispose(scene);
  }
}

// =====================================================================================
/**
 * Deathmoths: voam perto das lâmpadas nos trechos quentes. A luz da lanterna as atrai;
 * as fêmeas (maiores) atacam quem chega perto.
 */
export class Deathmoth extends Entity {
  readonly kind = 'deathmoth' as const;
  private readonly rig: MothRig;
  private readonly sound: LoopHandle;
  private readonly female: boolean;
  private state: 'wander' | 'orbit' | 'attack' | 'flee' = 'wander';
  private readonly vel = new THREE.Vector3();
  private readonly target = new THREE.Vector3();
  private retarget = 0;
  private cooldown = 2;
  private fleeTime = 0;
  private attackTime = 0;

  constructor(pos: THREE.Vector3, ctx: EntityContext, female: boolean) {
    super(pos, 60 + Math.random() * 50);
    this.female = female;
    this.position.y = 1.7;
    this.rig = buildDeathmoth(female);
    this.group.add(this.rig.root);
    this.sound = ctx.audio.loop('flutter', this.position);
  }

  update(dt: number, ctx: EntityContext): void {
    this.age += dt;
    this.life -= dt;
    this.cooldown -= dt;
    const cam = ctx.camera.position;
    const d = this.position.distanceTo(cam);
    const lit = ctx.flashlight.illuminates(this.position, ctx.camera, ctx.physics, 14);
    let speed = 1.4;

    if (this.state === 'flee') {
      this.fleeTime -= dt;
      tmp.copy(this.position).sub(cam).setY(0).normalize().multiplyScalar(4).add(this.position);
      this.target.set(tmp.x, 2.1, tmp.z);
      speed = 4;
      if (this.fleeTime <= 0) this.state = 'orbit';
    } else if (this.cooldown <= 0 && ((this.female && d < 9) || (lit && d < 12))) {
      if (this.state !== 'attack') {
        this.attackTime = 0;
        ctx.audio.screech(this.position);
      }
      this.state = 'attack';
      this.attackTime += dt;
      this.target.copy(cam).add(DOWN_OFFSET);
      speed = this.female ? 4.6 : 3.6;
      if (d < 0.8) {
        ctx.damage(this.female ? 18 : 9, this.position);
        ctx.flashlight.stutter(0.4);
        this.cooldown = 4;
        this.state = 'flee';
        this.fleeTime = 2.5;
      } else if (this.attackTime > 8) {
        this.cooldown = 5;
        this.state = 'flee';
        this.fleeTime = 2;
      }
    } else {
      // Ronda a lâmpada acesa mais próxima; sem lâmpada, vagueia
      const f = ctx.lights.nearestFixture(this.position);
      if (f && f.power > 0.2 && f.pos.distanceTo(this.position) < 15) {
        this.state = 'orbit';
        const a = this.age * 1.9 + this.group.id;
        this.target.set(f.pos.x + Math.cos(a) * 0.9, f.pos.y - 0.35 + Math.sin(a * 1.7) * 0.15, f.pos.z + Math.sin(a) * 0.9);
        speed = 2.2;
      } else {
        this.state = 'wander';
        this.retarget -= dt;
        if (this.retarget <= 0) {
          const a = Math.random() * Math.PI * 2;
          this.target.set(this.position.x + Math.cos(a) * 6, 1.2 + Math.random(), this.position.z + Math.sin(a) * 6);
          this.retarget = 3 + Math.random() * 3;
        }
      }
    }
    if (this.life <= 0 && this.state !== 'attack' && !this.isSeen(ctx, 0)) {
      this.alive = false;
      return;
    }

    // Voo errático: direção desejada + tremido, desviando de paredes com raycast
    const want = tmp.copy(this.target).sub(this.position);
    const dist = want.length();
    if (dist > 0.01) want.multiplyScalar(speed / dist);
    want.x += Math.sin(this.age * 7.3) * 0.8;
    want.y += Math.sin(this.age * 5.1) * 0.6;
    want.z += Math.cos(this.age * 6.7) * 0.8;
    this.vel.lerp(want, 1 - Math.exp(-dt * 3));
    const sp = this.vel.length();
    if (sp > 0.01) {
      const dir = { x: this.vel.x / sp, y: this.vel.y / sp, z: this.vel.z / sp };
      const hit = ctx.physics.castRay(this.position, dir, sp * dt + 0.5);
      if (hit) this.vel.multiplyScalar(-0.5).add(tmp.set((Math.random() - 0.5) * 2, 0.5, (Math.random() - 0.5) * 2));
      else this.position.addScaledVector(this.vel, dt);
    }
    this.position.y = THREE.MathUtils.clamp(this.position.y, 0.5, 2.3);

    // Orientação e batida de asas
    this.group.rotation.y = Math.atan2(this.vel.x, this.vel.z);
    this.group.rotation.x = THREE.MathUtils.clamp(-this.vel.y * 0.25, -0.5, 0.5);
    const beat = Math.sin(this.age * (this.state === 'attack' ? 26 : 17));
    this.rig.wings.forEach((w, i) => {
      const side = i < 2 ? 1 : -1;
      const hind = i % 2 === 1;
      w.rotation.z = side * (0.15 + beat * (hind ? 0.75 : 0.95));
    });

    const prox = THREE.MathUtils.clamp(1 - d / 12, 0, 1);
    this.sound.setPosition(this.position);
    this.sound.setGain(prox * (this.state === 'attack' ? 0.9 : 0.4));
  }

  override dispose(scene: THREE.Scene): void {
    this.sound.stop();
    super.dispose(scene);
  }
}
