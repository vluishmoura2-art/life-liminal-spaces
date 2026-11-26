import * as THREE from 'three';
import type { LevelMode } from '../LevelMode';
import type { ModeHost, Services } from '@/core/Services';
import type { LaunchOptions, WorldLevel } from '@/core/config';
import { LEVEL_CARDS } from '@/ui/Hud';
import { Progression } from './Progression';
import { HeatAndSteam } from './HeatAndSteam';
import { Interaction } from './Interaction';
import { findOpenSpawn } from './spots';

const ORIGIN = new THREE.Vector3(0, 0, 0);
/** Raio de streaming (chunks) por visibilidade: vapor e túneis estreitos do Level 2 enxergam pouco. */
const LOAD_RADIUS_OPEN = 2;
const LOAD_RADIUS_TUNNELS = 1.5;
/** Quão rápido a zona "sentida" (luz, neblina, som) acompanha o chunk sob o jogador (1/s). */
const ZONE_FOLLOW_RATE = 0.35;
/** Intervalos de apagão por nível (s): [mínimo, variação]. */
const BLACKOUT_INTERVAL: Record<1 | 2, [number, number]> = { 1: [70, 100], 2: [50, 60] };
const BLACKOUT_DURATION: [number, number] = [12, 22];
const BLACKOUT_RADIUS: [number, number] = [40, 15];
const FIRST_BLACKOUT_DELAY: [number, number] = [40, 30];

const rand = (range: [number, number]) => range[0] + Math.random() * range[1];

/**
 * Modo Exploração: Levels 0, 1 e 2 no mundo em chunks.
 * Orquestra progressão, apagões, calor/vapor, interação, entidades e ambiente — cada um no seu módulo.
 */
export class ExploreMode implements LevelMode {
  readonly isRun = false;
  zone = 0;
  /** Nível com que o mundo está gerado agora (null = mundo descartado pelo Level !). */
  private generated: WorldLevel | null = null;
  private nextBlackout = Infinity;
  readonly progression: Progression;
  private readonly heat: HeatAndSteam;
  private readonly interaction: Interaction;

  constructor(
    private readonly s: Services,
    private readonly host: ModeHost,
    options: LaunchOptions,
  ) {
    this.progression = new Progression(options.transitionL0Seconds, options.transitionL1Seconds, {
      onTransitionStart: () => {
        s.post.vhs.glitch(0.9);
        s.audio.staticBurst(0.3, 1.2);
      },
      onEnterLevel: (level) => this.enterLevel(level),
    });
    this.heat = new HeatAndSteam(s);
    this.interaction = new Interaction(s);
    this.interaction.onPortal = (p) => {
      if (p.kind === 'pool') host.enterLevel37(this.progression.level);
      else if (p.kind === 'motion') host.enterLevel94(this.progression.level);
      else if (p.kind === 'court') host.enterLevel188(this.progression.level);
      else host.enterLevelExclamation();
    };

    s.lights.onBlackoutStart = () => {
      s.audio.blackoutPop();
      s.post.vhs.glitch(0.5);
      s.post.vhs.burst(0.35);
      s.player.shake(0.6);
      s.flashlight.stutter(0.3);
    };
    s.lights.onRestoreStart = () => s.audio.restoreFlicker(2.2);
  }

  get currentLevel(): WorldLevel {
    return this.progression.level;
  }

  /** O mundo foi descartado (entrada no Level !): a próxima preparação regenera. */
  invalidate(): void {
    this.generated = null;
  }

  /** Garante o mundo gerado para `level` em volta da origem. */
  prepareWorld(level: WorldLevel): void {
    const { world, lights } = this.s;
    world.loadRadius = level === 2 ? LOAD_RADIUS_TUNNELS : LOAD_RADIUS_OPEN;
    if (this.generated !== level) {
      world.reset(level, ORIGIN);
      this.generated = level;
    }
    this.zone = level;
    lights.blackout.active = false;
    lights.gentle = null;
    this.s.environment.applyZone(level, false, 0, 0, true);
  }

  /** Começa uma partida neste nível (com ou sem as transições naturais). */
  startPlay(level: WorldLevel, progression: boolean): void {
    const { director, flashlight, player, world } = this.s;
    this.prepareWorld(level);
    this.progression.reset(level, progression);
    director.clear(this.s.scene);
    director.active = level > 0;
    director.level = level === 2 ? 2 : 1;
    director.grace = level === 2 ? 15 : 25;
    this.nextBlackout = rand(FIRST_BLACKOUT_DELAY);
    flashlight.on = level > 0;
    world.newChunkT = level;
    const spawn = findOpenSpawn(world, this.s.physics);
    if (spawn) {
      player.teleport(spawn.x, spawn.z);
      player.setYaw(spawn.yaw);
    }
  }

  updateIdle(dt: number, focus: THREE.Vector3): void {
    const { world, physics, lights, clock, camera, audio, environment, flashlight } = this.s;
    world.update(focus, 1);
    physics.update(dt, noop);
    lights.update(clock.elapsed, camera.position);
    const here = world.infoAtWorld(focus.x, focus.z);
    environment.applyZone(this.zone, here.fog, 0, dt);
    environment.applyGroundFog(world.fogMaterial.uniforms, this.zone, 0, clock.elapsed, camera.position, flashlight.on);
    const light = lights.illuminance(focus);
    this.heat.update(here.heat, light);
    audio.update(camera, this.zone, light, dt);
  }

  updatePlay(dt: number): void {
    const s = this.s;
    const { world, physics, player, lights, clock, camera, audio, environment, flashlight, post, director, vitals } = s;
    const playing = this.host.state === 'play';

    const alpha = physics.update(dt, (step) => player.fixedUpdate(step));
    player.update(alpha, dt);
    world.update(player.position, 1);

    const here = world.infoAtWorld(player.position.x, player.position.z);
    this.progression.update(dt, playing, player.speed, player.distance, here, world);
    this.zone += (here.t - this.zone) * Math.min(1, dt * ZONE_FOLLOW_RATE);
    world.loadRadius = this.zone > 1.5 ? LOAD_RADIUS_TUNNELS : LOAD_RADIUS_OPEN;

    this.updateBlackouts(dt);
    lights.update(clock.elapsed, camera.position);
    const blackout = lights.blackoutAt(player.position);
    environment.applyZone(this.zone, here.fog, blackout, dt);
    environment.applyGroundFog(world.fogMaterial.uniforms, this.zone, blackout, clock.elapsed, camera.position, flashlight.on);
    flashlight.update(dt, physics, camera);
    this.interaction.update(dt, playing);

    post.vhs.staticTarget += vitals.update(dt);
    if (this.progression.inTransition) post.vhs.trackingTarget += 0.12 + 0.2 * Math.sin(clock.elapsed * 0.3) ** 8;

    const light = lights.illuminance(player.position);
    this.heat.update(here.heat, light);
    director.update(dt, s.entityContext, blackout);
    audio.update(camera, this.zone, light, dt);
  }

  onKey(code: string): boolean {
    if (code === 'KeyE') this.interaction.use();
    else if (code === 'KeyQ') {
      if (this.s.vitals.drinkWater()) this.s.hud.toast('ÁGUA DE AMÊNDOA — VOCÊ SE SENTE MELHOR');
    } else return false;
    return true;
  }

  hudExtra(): undefined {
    return undefined;
  }

  /** Chegada vinda de um túnel do Level 37: mundo novo neste nível, cartão sobreposto. */
  arrive(level: 1 | 2): void {
    const { audio, hud } = this.s;
    this.startPlay(level, true);
    audio.setHiss(0.035);
    void hud.showLevelCard(LEVEL_CARDS[level], false, 4500).then(() => audio.setHiss(0.012));
  }

  /** Silencia sons próprios ao sair para o Level !. */
  suspend(): void {
    this.heat.mute();
    this.interaction.mute();
    this.s.director.clear(this.s.scene);
    this.s.director.active = false;
  }

  debugBlackout(): void {
    this.s.lights.triggerBlackout(this.s.player.position, 45, 15);
  }

  private enterLevel(level: 1 | 2): void {
    const { world, director, post, audio, hud } = this.s;
    world.newChunkT = level;
    world.forgetUnloaded(); // voltar pelo mesmo caminho não leva mais ao nível anterior
    this.generated = level;
    director.active = true;
    director.level = level;
    this.nextBlackout = rand([45, 40]);
    post.vhs.glitch(1);
    post.vhs.burst(0.5);
    audio.staticBurst(0.4, 1.5);
    audio.setHiss(0.035);
    void hud.showLevelCard(LEVEL_CARDS[level], false, 4500).then(() => audio.setHiss(0.012));
  }

  /** Apagões setorizados só nos Levels 1 e 2 (não durante a transição a partir do Level 0). */
  private updateBlackouts(dt: number): void {
    const { lights, player } = this.s;
    const level = this.progression.level;
    if (level === 0 || lights.blackout.active) return;
    this.nextBlackout -= dt;
    if (this.nextBlackout > 0) return;
    const inL2 = this.progression.phase === 'L2';
    this.nextBlackout = rand(BLACKOUT_INTERVAL[inL2 ? 2 : 1]);
    lights.triggerBlackout(player.position, rand(BLACKOUT_RADIUS), rand(BLACKOUT_DURATION));
  }
}

function noop(): void {}
