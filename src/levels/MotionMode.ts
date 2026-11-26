import * as THREE from 'three';
import type { LevelMode } from './LevelMode';
import type { ModeHost, Services } from '@/core/Services';
import type { Surface } from '@/world/World';
import { LEVEL_CARDS } from '@/ui/Hud';
import { MotionLevel, type MotionEntry } from '@/motion/MotionLevel';
import { AnimationDirector, buildAnimationRig } from '@/motion/Animations';
import { MOON, SKY } from '@/motion/motionMaterials';

/** Ciclo rígido (s): dia, pôr do sol rápido, noite, amanhecer. */
const DAY_S = 200;
const DUSK_S = 30;
const NIGHT_S = 150;
const DAWN_S = 20;
const CYCLE_S = DAY_S + DUSK_S + NIGHT_S + DAWN_S;
/** Começa com o dia já um pouco andado. */
const START_AT = 25;
const CAMERA_FAR = 1600;
const DEFAULT_FAR = 140;
const SKY_RADIUS = 900;
const MOON_DIR = new THREE.Vector3(0.72, 0.075, -0.69).normalize();
const SKY_DAY = new THREE.Color(0x2f8cff);
const SKY_DUSK = new THREE.Color(0x6a4f8a);
const SKY_NIGHT = new THREE.Color(0x000000);
const REACH_M = 2.4;

const noop = (): void => {};
const mmss = (s: number): string => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/**
 * Level 94 — "Motion". Classe 1 de dia (ninguém aparece), Classe 4 à noite: as Animations,
 * humanoides de massinha em stop-motion, patrulham as ruas e espiam pelas janelas.
 * Saídas: o porão da casa escura (Level 1/2) e o salão do Castelo Transparente.
 */
export class MotionMode implements LevelMode {
  readonly isRun = false;
  readonly currentLevel = 94 as const;
  zone = 0;
  private level: MotionLevel | null = null;
  private readonly director: AnimationDirector;
  private readonly sky: THREE.Mesh;
  private readonly moon: THREE.Mesh;
  private time = START_AT;
  private night = 0;
  private phaseName: 'day' | 'dusk' | 'night' | 'dawn' = 'day';
  private leaving = false;
  private aimPickup: number | null = null;
  private aimHotel = false;
  private readonly eye = new THREE.Vector3();
  private readonly look = new THREE.Vector3();
  private readonly tmp = new THREE.Vector3();
  private readonly horizon = new THREE.Color();
  /** Um boneco escondido só para pré-compilar os shaders no carregamento. */
  readonly warmupObject: THREE.Object3D;

  constructor(
    private readonly s: Services,
    private readonly host: ModeHost,
  ) {
    this.director = new AnimationDirector(s.scene);
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(SKY_RADIUS, 32, 16), SKY);
    this.sky.renderOrder = -10;
    this.sky.frustumCulled = false;
    this.moon = new THREE.Mesh(new THREE.CircleGeometry(48, 48), MOON);
    this.moon.frustumCulled = false;
    this.moon.renderOrder = -9;
    this.warmupObject = buildAnimationRig(1, true).root;
    this.warmupObject.visible = false;
  }

  get active(): boolean {
    return this.level !== null;
  }

  enter(entry: MotionEntry): boolean {
    if (this.level) return false;
    const { world, scene, physics, lights, camera, audio } = this.s;
    world.suspend();
    lights.gentle = null;
    lights.blackout.active = false;
    this.level = new MotionLevel(scene, physics, lights, world.materials, entry);
    const sp = this.level.spawn();
    this.level.update(this.tmp.set(sp.x, sp.y, sp.z), Infinity);
    physics.refreshQueries();
    camera.far = CAMERA_FAR;
    camera.updateProjectionMatrix();
    scene.add(this.sky, this.moon);
    this.time = START_AT;
    this.applyCycle(0);
    audio.setMotion(1, 0);
    return true;
  }

  exit(): void {
    if (!this.level) return;
    const { camera, audio, lights, hud, world, player } = this.s;
    this.director.clear();
    this.level.dispose();
    this.level = null;
    this.sky.removeFromParent();
    this.moon.removeFromParent();
    camera.far = DEFAULT_FAR;
    camera.updateProjectionMatrix();
    audio.setMotion(0, 0);
    lights.dim = 1;
    hud.prompt(null);
    player.speedMul = 1;
    world.suspended = false;
  }

  startPlay(entry: MotionEntry): void {
    this.enter(entry);
    const level = this.level;
    if (!level) return;
    const { player, flashlight } = this.s;
    const sp = level.spawn();
    player.teleport(sp.x, sp.z, sp.y);
    player.setYaw(sp.yaw);
    player.stamina = 1;
    flashlight.on = false;
    this.leaving = false;
  }

  /** Atravessou a pintura, a porta branca, o bueiro, a porta verde ou a porta seca do Level 37. */
  startFromPortal(entry: MotionEntry): void {
    const { post, audio, hud } = this.s;
    post.vhs.burst(0.7);
    post.vhs.glitch(1);
    audio.staticBurst(0.5, 1.0);
    this.startPlay(entry);
    audio.setHiss(0.03);
    void hud.showLevelCard(LEVEL_CARDS[94], false, 4500).then(() => audio.setHiss(0.012));
  }

  feedSpot(): { x: number; z: number; h: number; yaw: number; pitch: number } {
    return this.level?.feedSpot() ?? { x: 0, z: 0, h: 2, yaw: 0, pitch: 0 };
  }

  updateIdle(dt: number, focus: THREE.Vector3): void {
    const { physics, lights, clock, camera, audio, post } = this.s;
    this.level?.update(focus, 1);
    physics.update(dt, noop);
    this.applyCycle(0);
    this.followSky();
    this.level?.animate(dt, clock.elapsed, this.night);
    lights.update(clock.elapsed, camera.position);
    post.vhs.heatTarget = 0;
    audio.setMotion(1, this.night);
    audio.update(camera, 0, 0, dt);
  }

  updatePlay(dt: number): void {
    const level = this.level;
    if (!level) return;
    const { physics, player, lights, clock, camera, audio, flashlight, post, vitals } = this.s;
    const playing = this.host.state === 'play';

    const alpha = physics.update(dt, (step) => player.fixedUpdate(step));
    player.update(alpha, dt);
    level.update(player.position, 1);

    if (playing) this.time = (this.time + dt) % CYCLE_S;
    const indoors = level.houseAt(player.position.x, player.position.z) ? 1 : 0;
    this.applyCycle(indoors);
    this.followSky();
    level.animate(dt, clock.elapsed, this.night);
    lights.update(clock.elapsed, camera.position);
    flashlight.update(dt, physics, camera);
    post.vhs.heatTarget = 0;
    post.vhs.staticTarget += vitals.update(dt) + this.night * 0.02;

    camera.getWorldPosition(this.eye);
    this.director.update(dt, {
      level,
      physics,
      audio,
      player: player.position,
      eye: this.eye,
      playerMoving: player.speed > 0.4,
      playerSprinting: player.sprinting,
      flashlightOn: flashlight.on,
      playing,
      night: this.night,
      damage: (amount, from) => this.s.entityContext.damage(amount, from),
      onSpotted: (pos) => {
        audio.screech(pos);
        post.vhs.glitch(0.7);
        post.vhs.burst(0.3);
      },
    });

    this.interact(playing);
    this.checkExits(playing);
    audio.setMotion(1, this.night);
    audio.update(camera, 0, 0, dt);
  }

  onKey(code: string): boolean {
    if (code === 'KeyE') {
      if (this.aimHotel && !this.leaving) {
        this.leaving = true;
        this.s.audio.pickup();
        this.s.post.vhs.burst(0.6);
        // a janela do quarto de hotel dentro da casa de brinquedo dá direto no pátio do Level 188
        this.host.enterLevel188(94);
        return true;
      }
      this.pickUp();
      return true;
    }
    if (code === 'KeyQ') {
      if (this.s.vitals.drinkWater()) this.s.hud.toast('ÁGUA DE AMÊNDOA — VOCÊ SE SENTE MELHOR');
      return true;
    }
    return false;
  }

  hudExtra(): string {
    const t = this.time;
    if (t < DAY_S) return `☀ PÔR DO SOL EM ${mmss(DAY_S - t)}`;
    if (t < DAY_S + DUSK_S) return '☀ O SOL ESTÁ SE PONDO — PROCURE ABRIGO';
    if (t < DAY_S + DUSK_S + NIGHT_S) return `☾ AMANHECER EM ${mmss(DAY_S + DUSK_S + NIGHT_S - t)}`;
    return '☀ AMANHECENDO';
  }

  surfaceAt(x: number, z: number): Surface {
    return this.level?.surfaceAt(x, z, this.s.player.position.y) ?? 'grass';
  }

  // ------------------------------------------------------------------ partes

  /** Dia/noite: neblina, luz ambiente, céu, lua, postes. Avisa nas viradas. */
  private applyCycle(indoors: number): void {
    const t = this.time;
    let night: number;
    let dusk: number;
    let phase: typeof this.phaseName;
    if (t < DAY_S) {
      night = 0;
      dusk = 0;
      phase = 'day';
    } else if (t < DAY_S + DUSK_S) {
      const k = (t - DAY_S) / DUSK_S;
      night = THREE.MathUtils.smoothstep(k, 0.3, 1);
      dusk = Math.sin(k * Math.PI);
      phase = 'dusk';
    } else if (t < DAY_S + DUSK_S + NIGHT_S) {
      night = 1;
      dusk = 0;
      phase = 'night';
    } else {
      const k = (t - DAY_S - DUSK_S - NIGHT_S) / DAWN_S;
      night = 1 - THREE.MathUtils.smoothstep(k, 0, 0.8);
      dusk = Math.sin(k * Math.PI) * 0.6;
      phase = 'dawn';
    }
    if (phase !== this.phaseName) this.onPhase(phase);
    this.phaseName = phase;
    this.night = night;
    this.zone = night;
    const { environment, lights } = this.s;
    this.horizon.copy(environment.applyMotion(night, dusk, indoors));
    const u = SKY.uniforms;
    ((u.uTop as THREE.IUniform).value as THREE.Color).copy(SKY_DAY).lerp(SKY_DUSK, dusk).lerp(SKY_NIGHT, night);
    ((u.uHorizon as THREE.IUniform).value as THREE.Color).copy(this.horizon);
    MOON.opacity = THREE.MathUtils.smoothstep(night, 0.3, 1);
    this.moon.visible = MOON.opacity > 0.01;
    lights.dim = THREE.MathUtils.smoothstep(night, 0.4, 0.9);
  }

  private onPhase(phase: 'day' | 'dusk' | 'night' | 'dawn'): void {
    const { hud, post, audio } = this.s;
    if (this.host.state !== 'play') return;
    if (phase === 'dusk') {
      hud.toast('O SOL ESTÁ SE PONDO — PROCURE ABRIGO');
      post.vhs.glitch(0.5);
    } else if (phase === 'night') {
      hud.toast('NOITE — ALGO ESTÁ ANDANDO PELAS RUAS');
      post.vhs.glitch(0.8);
      audio.staticBurst(0.25, 1.2);
    } else if (phase === 'day') hud.toast('AMANHECEU');
  }

  private followSky(): void {
    const cam = this.s.camera.position;
    this.sky.position.copy(cam);
    this.moon.position.copy(cam).addScaledVector(MOON_DIR, SKY_RADIUS * 0.85);
    this.moon.lookAt(cam);
  }

  /** Mira em suprimentos (Água de Amêndoa, pilhas) em cima das mesas. */
  private interact(playing: boolean): void {
    const level = this.level;
    const { camera, physics, hud } = this.s;
    if (!level || !playing) {
      hud.prompt(null);
      return;
    }
    camera.getWorldPosition(this.eye);
    camera.getWorldDirection(this.look);
    const hit = physics.castRay(this.eye, this.look, REACH_M);
    const p = hit ? level.pickupByCollider.get(hit.collider.handle) : undefined;
    this.aimPickup = p && !p.taken ? hit?.collider.handle ?? null : null;
    this.aimHotel = !!hit && level.hotelColliders.has(hit.collider.handle);
    if (this.aimHotel) {
      hud.prompt('[E] ABRIR A JANELA DO QUARTO DE HOTEL');
      return;
    }
    hud.prompt(this.aimPickup !== null && p ? (p.kind === 'water' ? '[E] PEGAR ÁGUA DE AMÊNDOA' : '[E] PEGAR PILHAS') : null);
  }

  private pickUp(): void {
    const level = this.level;
    if (!level || this.aimPickup === null) return;
    const p = level.pickupByCollider.get(this.aimPickup);
    if (!p || p.taken) return;
    const { audio, hud, vitals, flashlight } = this.s;
    p.taken = true;
    p.mesh.visible = false;
    audio.pickup();
    if (p.kind === 'water') {
      vitals.water++;
      hud.toast('+1 ÁGUA DE AMÊNDOA');
    } else {
      flashlight.recharge();
      hud.toast('PILHAS NOVAS — LANTERNA 100%');
    }
    this.aimPickup = null;
  }

  /** Porão da casa escura → Level 1/2; fundo do salão do castelo → fim. */
  private checkExits(playing: boolean): void {
    const level = this.level;
    if (!level || !playing || this.leaving) return;
    const p = this.s.player.position;
    for (const e of level.exits()) {
      if (p.y < -2.0 && p.x > e.x0 && p.x < e.x1 && p.z > e.z0 && p.z < e.z1) {
        this.leaving = true;
        this.host.leaveMotion(e.to);
        return;
      }
    }
    if (level.castleExit(p)) {
      this.leaving = true;
      this.host.escape('VOCÊ ATRAVESSOU O CASTELO TRANSPARENTE', 'O SALÃO PRINCIPAL DESCE PARA NÍVEIS MAIS PROFUNDOS<br>FIM DA GRAVAÇÃO');
    }
  }
}
