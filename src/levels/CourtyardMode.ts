import * as THREE from 'three';
import type { LevelMode } from './LevelMode';
import type { ModeHost, Services } from '@/core/Services';
import type { Surface } from '@/world/World';
import type { LightSystem } from '@/world/LightSystem';
import type { EntityContext } from '@/entities/Entity';
import type { LoopHandle } from '@/audio/AudioEngine';
import { Smiler } from '@/entities/Creatures';
import { LEVEL_CARDS } from '@/ui/Hud';
import { mulberry32 } from '@/world/rng';
import { CourtLevel, type CourtEntry } from '@/court/CourtLevel';
import { CourtStalker, WindowWatchers, farRingParam } from '@/court/CourtEntities';

const CAMERA_FAR = 170;
const DEFAULT_FAR = 140;
const REACH_M = 2.4;
/** Correr faz barulho: um "evento" de som a cada tantos segundos correndo. */
const SPRINT_NOISE_S = 1.6;
const MAX_STALKERS = 4;
const MAX_SMILERS = 3;
const SMILER_GRACE_S = 18;

const noop = (): void => {};
const frustum = new THREE.Frustum();
const projScreen = new THREE.Matrix4();

/**
 * Level 188 — "The Courtyard of Windows" (Classe 4). O pátio aberto parece seguro e silencioso,
 * mas não há onde se esconder do olhar de centenas de janelas. Windows observam lá de cima,
 * Smilers esperam nos cantos escuros, Skin-Stealers patrulham os corredores e atravessam o pátio
 * quando ouvem barulho. Saída: a escada de emergência no corredor leste.
 */
export class CourtyardMode implements LevelMode {
  readonly isRun = false;
  readonly currentLevel = 188 as const;
  /** Poeira fria. */
  readonly zone = 1;
  private level: CourtLevel | null = null;
  private watchers: WindowWatchers | null = null;
  private readonly stalkers: CourtStalker[] = [];
  private readonly smilers: Smiler[] = [];
  private readonly ctx: EntityContext;
  private readonly rand = mulberry32(Date.now() & 0xffff);
  private indoors = 0;
  private sprintNoise = 0;
  private smilerRoll = 6;
  private time = 0;
  private aimExit = false;
  private leaving = false;
  private shattered = 0;
  private staticLoop: LoopHandle | null = null;
  private readonly eye = new THREE.Vector3();
  private readonly look = new THREE.Vector3();
  private readonly probe = new THREE.Vector3();

  constructor(
    private readonly s: Services,
    private readonly host: ModeHost,
  ) {
    // Smilers só existem no escuro: o pátio aberto conta como iluminado (claraboia)
    const base = s.entityContext;
    const lights = {
      illuminance: (p: THREE.Vector3) => {
        const level = this.level;
        if (!level) return s.lights.illuminance(p);
        return level.darkRoomAt(p.x, p.z) ? 0 : s.lights.illuminance(p) + level.ambientAt(p.x, p.z);
      },
    } as unknown as LightSystem;
    this.ctx = {
      scene: base.scene,
      camera: base.camera,
      player: base.player,
      flashlight: base.flashlight,
      lights,
      physics: base.physics,
      audio: base.audio,
      vhs: base.vhs,
      get elapsed() {
        return base.elapsed;
      },
      damage: (amount, from) => base.damage(amount, from),
    };
  }

  get active(): boolean {
    return this.level !== null;
  }

  enter(entry: CourtEntry): boolean {
    if (this.level) return false;
    const { world, scene, physics, lights, camera, audio, environment } = this.s;
    world.suspend();
    lights.gentle = null;
    lights.blackout.active = false;
    this.level = new CourtLevel(scene, physics, lights, world.materials, entry);
    this.watchers = new WindowWatchers(this.level.spots, this.level.pulseSpots, this.rand);
    this.level.group.add(this.watchers.group);
    camera.far = CAMERA_FAR;
    camera.updateProjectionMatrix();
    environment.applyCourtyard(0);
    audio.setCourtyard(1, 0);
    this.time = 0;
    this.shattered = 0;
    this.smilerRoll = SMILER_GRACE_S;
    return true;
  }

  exit(): void {
    if (!this.level) return;
    const { camera, audio, hud, world, player, scene } = this.s;
    for (const e of [...this.stalkers, ...this.smilers]) e.dispose(scene);
    this.stalkers.length = 0;
    this.smilers.length = 0;
    this.watchers?.dispose();
    this.watchers = null;
    this.level.dispose();
    this.level = null;
    this.staticLoop?.stop();
    this.staticLoop = null;
    camera.far = DEFAULT_FAR;
    camera.updateProjectionMatrix();
    audio.setCourtyard(0, 0);
    hud.prompt(null);
    player.speedMul = 1;
    world.suspended = false;
  }

  startPlay(entry: CourtEntry): void {
    this.enter(entry);
    const level = this.level;
    if (!level) return;
    const { player, flashlight } = this.s;
    const sp = level.spawn();
    player.teleport(sp.x, sp.z, sp.y);
    player.setYaw(sp.yaw);
    player.stamina = entry === '!' ? 0 : 1;
    // nos corredores escuros a lanterna já vem ligada; no pátio a claraboia basta
    flashlight.on = entry === 1 || entry === 2;
    this.leaving = false;
    this.indoors = level.indoorsAt(sp.x, sp.z);
    // dois Skin-Stealers patrulhando o anel, longe do jogador
    for (let i = 0; i < 2; i++) this.spawnStalker();
  }

  /** Porta de metal, elevador de carga, porta de manutenção, casa-de-brinquedo, vidro fosco ou fim do Level !. */
  startFromPortal(entry: CourtEntry): void {
    const { post, audio, hud, player } = this.s;
    post.vhs.burst(entry === '!' ? 1 : 0.6);
    post.vhs.glitch(1);
    audio.staticBurst(entry === '!' ? 0.8 : 0.4, entry === '!' ? 1.4 : 1.0);
    this.startPlay(entry);
    audio.setHiss(0.03);
    if (entry === '!') {
      player.shake(1);
      hud.toast('VOCÊ CAI EXAUSTO NO CONCRETO MOLHADO. SILÊNCIO.');
    }
    void hud.showLevelCard(LEVEL_CARDS[188], false, 4800).then(() => audio.setHiss(0.012));
  }

  feedSpot(): { x: number; z: number; h: number; yaw: number; pitch: number } {
    return this.level?.feedSpot() ?? { x: 0, z: 0, h: 2, yaw: 0, pitch: 0 };
  }

  updateIdle(dt: number, focus: THREE.Vector3): void {
    const { physics, lights, clock, camera, audio, environment, post, flashlight } = this.s;
    physics.update(dt, noop);
    lights.update(clock.elapsed, camera.position);
    environment.applyCourtyard(0);
    post.vhs.heatTarget = 0;
    this.watchers?.update(dt, { camera, physics, flashlight, player: focus, indoors: 1, elapsed: clock.elapsed, playing: false });
    audio.setCourtyard(1, 0);
    audio.update(camera, 1, 0, dt);
  }

  updatePlay(dt: number): void {
    const level = this.level;
    const watchers = this.watchers;
    if (!level || !watchers) return;
    const { physics, player, lights, clock, camera, audio, environment, flashlight, post, vitals, hud } = this.s;
    const playing = this.host.state === 'play';
    this.time += dt;

    const alpha = physics.update(dt, (step) => player.fixedUpdate(step));
    player.update(alpha, dt);

    const want = level.indoorsAt(player.position.x, player.position.z);
    this.indoors += (want - this.indoors) * Math.min(1, dt * 3);
    lights.update(clock.elapsed, camera.position);
    environment.applyCourtyard(this.indoors);
    flashlight.update(dt, physics, camera);
    post.vhs.heatTarget = 0;
    post.vhs.staticTarget += vitals.update(dt);

    // Windows: encarar = chiado crescente; estourar = vidro chovendo e os de baixo ouvindo
    const ev = watchers.update(dt, { camera, physics, flashlight, player: player.position, indoors: this.indoors, elapsed: clock.elapsed, playing });
    const stare = watchers.stare;
    post.vhs.staticTarget += stare * stare * 0.55;
    post.vhs.trackingTarget += stare * 0.35;
    if (!this.staticLoop && audio.running) this.staticLoop = audio.loop('static', camera.position);
    if (this.staticLoop) {
      this.staticLoop.setPosition(camera.position);
      this.staticLoop.setGain(stare > 0.15 ? stare * 0.35 : 0, 0.1);
    }
    if (ev && playing) this.onWindowEvent(ev.pos, ev.shatter);
    if (watchers.allEyes && playing) {
      post.vhs.glitch(0.9);
      post.vhs.burst(0.4);
      audio.staticBurst(0.35, 1.0);
      hud.toast('TODAS AS JANELAS ESTÃO OLHANDO PARA VOCÊ');
    }

    this.updateNoise(dt, playing);
    this.updateStalkers(dt);
    this.updateSmilers(dt, playing);
    this.interact(playing);

    audio.setCourtyard(1, this.indoors);
    audio.update(camera, 1, lights.illuminance(player.position), dt);
  }

  onKey(code: string): boolean {
    if (code === 'KeyE') {
      if (this.aimExit && !this.leaving) {
        this.leaving = true;
        this.s.audio.pickup();
        this.s.post.vhs.burst(0.6);
        this.host.leaveCourtyard(this.rand() < 0.5 ? 1 : 2);
      }
      return true;
    }
    if (code === 'KeyQ') {
      if (this.s.vitals.drinkWater()) this.s.hud.toast('ÁGUA DE AMÊNDOA — VOCÊ SE SENTE MELHOR');
      return true;
    }
    return false;
  }

  hudExtra(): string | undefined {
    const stare = this.watchers?.stare ?? 0;
    if (stare > 0.3) return '◉ NÃO ENCARE AS JANELAS';
    if (this.indoors < 0.3) return '◉ EXPOSTO';
    return undefined;
  }

  surfaceAt(x: number, z: number): Surface {
    return this.level?.surfaceAt(x, z) ?? 'concrete';
  }

  // ------------------------------------------------------------------ partes

  private onWindowEvent(pos: THREE.Vector3, shatter: boolean): void {
    const { post, audio, hud, player } = this.s;
    post.vhs.burst(1);
    post.vhs.glitch(1);
    audio.staticBurst(0.6, 1.3);
    if (!shatter) return;
    audio.glassShatter(pos, Math.sqrt((2 * Math.max(0.5, pos.y)) / 9.8));
    player.shake(0.35);
    this.shattered++;
    if (this.shattered === 1) hud.toast('O VIDRO ESTOUROU — ALGO NOS CORREDORES OUVIU');
    // o barulho atrai quem está no térreo (e às vezes traz mais um)
    if (this.stalkers.length < MAX_STALKERS && this.rand() < 0.6) this.spawnStalker();
    const target = player.position.clone();
    target.y = 0;
    for (const st of this.stalkers) st.hear(target);
  }

  /** Correr no concreto ecoa pelo poço: o Skin-Stealer mais próximo vem ver. */
  private updateNoise(dt: number, playing: boolean): void {
    const p = this.s.player;
    if (!playing || !p.sprinting || p.speed < 3) {
      this.sprintNoise = Math.max(0, this.sprintNoise - dt);
      return;
    }
    this.sprintNoise += dt;
    if (this.sprintNoise < SPRINT_NOISE_S) return;
    this.sprintNoise = 0;
    let best: CourtStalker | null = null;
    let bd = Infinity;
    for (const st of this.stalkers) {
      const d = st.position.distanceTo(p.position);
      if (d < bd) {
        bd = d;
        best = st;
      }
    }
    // no pátio aberto o eco chega a qualquer lugar; nos corredores só perto
    if (best && (this.indoors < 0.5 || bd < 22)) best.hear(new THREE.Vector3(p.position.x, 0, p.position.z));
  }

  private spawnStalker(): void {
    const st = new CourtStalker(farRingParam(this.s.player.position, this.rand), this.ctx);
    this.s.scene.add(st.group);
    this.stalkers.push(st);
  }

  private updateStalkers(dt: number): void {
    for (const st of this.stalkers) st.update(dt, this.ctx);
  }

  /** Smilers nascem raramente em cantos escuros fora do quadro e somem com luz. */
  private updateSmilers(dt: number, playing: boolean): void {
    const level = this.level;
    const { scene, player, camera, physics } = this.s;
    for (const e of this.smilers) e.update(dt, this.ctx);
    for (let i = this.smilers.length - 1; i >= 0; i--) {
      const e = this.smilers[i];
      if (!e) continue;
      if (!e.alive || e.position.distanceTo(player.position) > 45) {
        e.dispose(scene);
        this.smilers.splice(i, 1);
      }
    }
    if (!level || !playing) return;
    this.smilerRoll -= dt;
    if (this.smilerRoll > 0) return;
    this.smilerRoll = 5 + this.rand() * 6;
    if (this.smilers.length >= MAX_SMILERS || this.rand() > 0.55) return;
    projScreen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    frustum.setFromProjectionMatrix(projScreen);
    const spots = level.smilerSpots;
    for (let tries = 0; tries < 20; tries++) {
      const c = spots[Math.floor(this.rand() * spots.length)];
      if (!c) continue;
      const d = Math.hypot(c.x - player.position.x, c.z - player.position.z);
      if (d < 7 || d > 26) continue;
      this.probe.set(c.x, 1.6, c.z);
      if (this.ctx.lights.illuminance(this.probe) > 0.08) continue;
      if (this.smilers.some((s) => s.position.distanceTo(c) < 4)) continue;
      if (frustum.containsPoint(this.probe) && physics.lineOfSight(camera.position, this.probe, 0.6)) continue;
      const e = new Smiler(c.clone(), this.ctx);
      e.group.rotation.y = Math.atan2(player.position.x - c.x, player.position.z - c.z);
      scene.add(e.group);
      this.smilers.push(e);
      return;
    }
  }

  /** Mira na porta da escada de emergência. */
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
    this.aimExit = !!hit && level.exitColliders.has(hit.collider.handle);
    hud.prompt(this.aimExit ? '[E] DESCER PELA ESCADA DE EMERGÊNCIA' : null);
  }
}
