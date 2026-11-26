import * as THREE from 'three';
import type { LevelMode } from './LevelMode';
import type { ModeHost, Services } from '@/core/Services';
import type { Surface } from '@/world/World';
import { LEVEL_CARDS } from '@/ui/Hud';
import { PoolLevel, type PoolEntry } from '@/pool/PoolLevel';
import { Watcher } from '@/pool/Watcher';
import { POOL_UNIFORMS, WATER_Y } from '@/pool/poolMaterials';

/** Velocidade do tobogã (m/s). */
const SLIDE_SPEED = 6.5;
/** Fôlego debaixo d'água (s) e dano depois disso (HP/s). */
const BREATH_SECONDS = 28;
const DROWN_PER_S = 7;
/** Hydrolitis Plague: dreno lento na água estagnada (HP/s) e quanto do fôlego de corrida ela come. */
const HYDROLITIS_PER_S = 1.4;
const HYDROLITIS_STAMINA_PER_S = 0.06;
const REACH_M = 2.4;
const PROMPT_DOOR = '[E] ABRIR A PORTA BRANCA';
const PROMPT_GLASS = '[E] ABRIR A PORTA DE VIDRO FOSCO';
const PROMPT_TUNNEL_DIST = 4.5;

const noop = (): void => {};

/**
 * Level 37 — Sublimity / The Poolrooms (Classe 1). Sem perseguições: só água morna, azulejo,
 * eco e a sensação de estar sendo observado. Saídas: túneis no fundo das piscinas (Level 1/2)
 * e uma porta branca seca numa plataforma alta.
 */
export class PoolMode implements LevelMode {
  readonly isRun = false;
  readonly currentLevel = 37 as const;
  /** Só para a cor da poeira (fria). */
  readonly zone = 1;
  private level: PoolLevel | null = null;
  private readonly watcher: Watcher;
  private breath = 1;
  private wasInWater = false;
  private wasSwimming = false;
  private hydrolitisWarned = false;
  private murk = 0;
  private aimDoor = false;
  private aimGlass = false;
  private leaving = false;
  private readonly eye = new THREE.Vector3();
  private readonly look = new THREE.Vector3();
  private readonly body = new THREE.Vector3();

  constructor(
    private readonly s: Services,
    private readonly host: ModeHost,
  ) {
    this.watcher = new Watcher(s.scene);
  }

  get active(): boolean {
    return this.level !== null;
  }

  /** Troca o mundo atual pelas Poolrooms. Retorna false se já estava aqui. */
  enter(entry: PoolEntry): boolean {
    if (this.level) return false;
    const { world, scene, physics, lights, player, audio, environment } = this.s;
    world.suspend();
    lights.gentle = null;
    lights.blackout.active = false;
    this.level = new PoolLevel(scene, physics, lights, world.materials, entry);
    this.level.update(this.originCenter(), Infinity);
    physics.refreshQueries();
    POOL_UNIFORMS.uCaustic.value = 1;
    player.waterY = WATER_Y;
    audio.setPool(1, false);
    environment.applyPool(false, 0);
    this.watcher.reset();
    return true;
  }

  exit(): void {
    if (!this.level) return;
    const { player, audio, hud, world, post } = this.s;
    this.level.dispose();
    this.level = null;
    this.watcher.reset();
    POOL_UNIFORMS.uCaustic.value = 0;
    player.waterY = null;
    player.speedMul = 1;
    player.drift.set(0, 0);
    audio.setPool(0, false);
    post.vhs.heatTarget = 0;
    hud.prompt(null);
    world.suspended = false;
  }

  /** Jogador na chegada (salão de pilares, ou caindo numa piscina funda vindo do Level !). */
  startPlay(entry: PoolEntry): void {
    this.enter(entry);
    const level = this.level;
    if (!level) return;
    const { player, flashlight } = this.s;
    const sp = level.spawn();
    player.teleport(sp.x, sp.z, sp.y);
    player.setYaw(sp.yaw);
    player.stamina = 1;
    flashlight.on = false;
    this.breath = 1;
    this.leaving = false;
    this.hydrolitisWarned = false;
    this.wasInWater = sp.y < WATER_Y;
    this.wasSwimming = false;
  }

  /** Atravessou uma passagem (porta úmida, escadaria alagada, escotilha, cortina de vapor). */
  startFromPortal(entry: PoolEntry): void {
    const { post, audio, hud } = this.s;
    post.vhs.burst(entry === '!' ? 1 : 0.6);
    post.vhs.glitch(1);
    audio.staticBurst(entry === '!' ? 0.8 : 0.4, entry === '!' ? 1.4 : 1.0);
    this.startPlay(entry);
    audio.setHiss(0.03);
    void hud.showLevelCard(LEVEL_CARDS[37], false, 4500).then(() => audio.setHiss(0.012));
  }

  /** Câmera do menu. */
  feedSpot(): { x: number; z: number; h: number; yaw: number; pitch: number } {
    return this.level?.feedSpot() ?? { x: 0, z: 0, h: 2, yaw: 0, pitch: 0 };
  }

  updateIdle(dt: number, focus: THREE.Vector3): void {
    const { physics, lights, clock, camera, audio, environment, post } = this.s;
    POOL_UNIFORMS.uPoolTime.value = clock.elapsed;
    this.level?.update(focus, 1);
    physics.update(dt, noop);
    lights.update(clock.elapsed, camera.position);
    environment.applyPool(false, 0);
    post.vhs.heatTarget = 0;
    audio.setPool(1, false);
    audio.update(camera, 0, 0, dt);
  }

  updatePlay(dt: number): void {
    const level = this.level;
    if (!level) return;
    const { physics, player, lights, clock, camera, audio, environment, flashlight, post, vitals } = this.s;
    const playing = this.host.state === 'play';
    POOL_UNIFORMS.uPoolTime.value = clock.elapsed;

    const alpha = physics.update(dt, (step) => {
      this.slide();
      player.fixedUpdate(step);
    });
    player.update(alpha, dt);
    level.update(player.position, 1);

    const here = level.info(player.position.x, player.position.z);
    const murky = here?.murky ? 1 : 0;
    this.murk += (murky - this.murk) * Math.min(1, dt * 0.8);
    const under = player.underwater;

    lights.update(clock.elapsed, camera.position);
    environment.applyPool(under, this.murk);
    flashlight.update(dt, physics, camera);
    post.vhs.heatTarget = under ? 0.55 : 0;
    post.vhs.staticTarget += vitals.update(dt);

    this.splashes();
    this.breathe(dt, under, playing);
    this.hydrolitis(dt, murky > 0, playing);
    this.interact(playing);
    this.checkExits(playing);

    camera.getWorldPosition(this.eye);
    this.watcher.update(dt, {
      camera,
      physics,
      flashlight,
      underwater: under,
      spots: () => level.spots(),
      onVanish: (pos, seen) => {
        if (!seen) return;
        audio.whoosh(pos);
        post.vhs.glitch(0.25);
      },
    });

    audio.setPool(1, under);
    audio.update(camera, 0, 0, dt);
  }

  onKey(code: string): boolean {
    if (code === 'KeyE') {
      if (this.aimDoor && !this.leaving) {
        this.leaving = true;
        this.s.audio.pickup();
        this.s.post.vhs.burst(0.6);
        // a porta seca leva ao interior de uma das casas do Level 94
        this.host.enterLevel94(37);
      } else if (this.aimGlass && !this.leaving) {
        this.leaving = true;
        this.s.audio.pickup();
        this.s.post.vhs.burst(0.6);
        // a porta de vidro fosco desemboca no piso úmido do pátio do Level 188
        this.host.enterLevel188(37);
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
    if (this.s.player.underwater || this.breath < 0.99) return `FÔLEGO ${Math.round(Math.max(0, this.breath) * 100)}%  [ESPAÇO] SUBIR  [X] MERGULHAR`;
    if (this.s.player.swimming) return '[ESPAÇO] SUBIR/SAIR  [X] MERGULHAR';
    return undefined;
  }

  surfaceAt(): Surface {
    const p = this.s.player;
    if (p.swimming) return 'swim';
    return p.waterDepth > 0.05 ? 'wade' : 'tile';
  }

  // ------------------------------------------------------------------ partes

  private originCenter(): THREE.Vector3 {
    return new THREE.Vector3(13.5, 0, 13.5);
  }

  /** Tobogãs: acima da água, dentro da calha, o jogador é levado ladeira abaixo. */
  private slide(): void {
    const level = this.level;
    const p = this.s.player;
    p.drift.set(0, 0);
    if (!level) return;
    const x = p.position.x;
    const z = p.position.z;
    if (p.position.y < WATER_Y + 0.1) return;
    for (const s of level.slides()) {
      if (x > s.x0 && x < s.x1 && z > s.z0 && z < s.z1) {
        p.drift.set(s.dirX * SLIDE_SPEED, s.dirZ * SLIDE_SPEED);
        return;
      }
    }
  }

  /** Respingos ao entrar na água, mergulhar e sair; bolhas ao afundar. */
  private splashes(): void {
    const { player, audio, post } = this.s;
    const inWater = player.waterDepth > 0.02;
    if (inWater && !this.wasInWater) {
      const fall = Math.max(0, -player.verticalSpeed);
      if (fall > 2) {
        audio.splash(Math.min(1.5, fall / 7));
        post.vhs.burst(Math.min(0.6, fall / 15));
        player.shake(Math.min(1, fall / 8));
      } else audio.footstep('wade', false);
    }
    if (player.swimming && !this.wasSwimming && player.verticalSpeed < -1) audio.bubbles(5);
    this.wasInWater = inWater;
    this.wasSwimming = player.swimming;
  }

  private breathe(dt: number, under: boolean, playing: boolean): void {
    const { audio, vitals, post } = this.s;
    if (under) {
      const before = this.breath;
      this.breath -= dt / BREATH_SECONDS;
      if (Math.floor(before * 6) !== Math.floor(this.breath * 6)) audio.bubbles(2);
      if (this.breath <= 0 && playing) {
        vitals.sap(DROWN_PER_S, dt);
        post.vhs.staticTarget += 0.15;
      }
    } else {
      if (this.breath < 0.35) audio.bubbles(1);
      this.breath = Math.min(1, this.breath + dt * 0.5);
    }
  }

  /** Hydrolitis Plague: água turva e esverdeada que drena saúde e fôlego devagar. */
  private hydrolitis(dt: number, murky: boolean, playing: boolean): void {
    const { player, vitals, hud, post } = this.s;
    if (!murky || player.waterDepth <= 0.02 || !playing) return;
    if (!this.hydrolitisWarned) {
      this.hydrolitisWarned = true;
      hud.toast('ÁGUA ESTAGNADA — SUA PELE FORMIGA (HYDROLITIS)');
    }
    vitals.sap(HYDROLITIS_PER_S, dt);
    player.stamina = Math.max(0, player.stamina - HYDROLITIS_STAMINA_PER_S * dt);
    post.vhs.staticTarget += 0.03;
  }

  /** Mira na porta branca ou perto de um túnel submerso. */
  private interact(playing: boolean): void {
    const level = this.level;
    const { camera, physics, hud, player } = this.s;
    if (!level || !playing) {
      hud.prompt(null);
      return;
    }
    camera.getWorldPosition(this.eye);
    camera.getWorldDirection(this.look);
    const hit = physics.castRay(this.eye, this.look, REACH_M);
    this.aimDoor = !!hit && level.doorColliders.has(hit.collider.handle);
    this.aimGlass = !!hit && level.glassDoorColliders.has(hit.collider.handle);
    let prompt: string | null = this.aimDoor ? PROMPT_DOOR : this.aimGlass ? PROMPT_GLASS : null;
    if (!prompt && player.underwater) {
      for (const e of level.exits()) {
        if (e.center.distanceTo(this.eye) < PROMPT_TUNNEL_DIST) {
          prompt = 'UM TÚNEL ESCURO NO FUNDO... NADE PARA DENTRO';
          break;
        }
      }
    }
    hud.prompt(prompt);
  }

  /** Nadou para dentro de um túnel no fundo: volta ao Level 1 ou ao Level 2. */
  private checkExits(playing: boolean): void {
    const level = this.level;
    if (!level || !playing || this.leaving) return;
    const p = this.s.player.position;
    this.body.set(p.x, p.y + 0.9, p.z);
    for (const e of level.exits()) {
      const b = this.body;
      if (b.x > e.min.x && b.x < e.max.x && b.y > e.min.y && b.y < e.max.y && b.z > e.min.z && b.z < e.max.z) {
        this.leaving = true;
        this.host.leavePool(e.to);
        return;
      }
    }
  }
}
