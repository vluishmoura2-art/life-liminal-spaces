import * as THREE from 'three';
import type { LevelMode } from './LevelMode';
import type { ModeHost, Services } from '@/core/Services';
import { LEVEL_CARDS } from '@/ui/Hud';
import { EXIT_DOOR_FROM_END, LIT_DOOR_FROM_END, RUN_LENGTH, RUN_WIDTH, RunLevel, type PickupKind } from '@/run/RunLevel';
import { Horde } from '@/run/Horde';
import type { LoopHandle } from '@/audio/AudioEngine';

/** Ajustes de corrida do Level !: mais rápido, fôlego longo, câmera sacudindo. */
const RUN_SPEED = 6.3;
const RUN_STAMINA_SECONDS = 45;
const RUN_BOB_SCALE = 2;
/** Valores do jogador fora do Level !. */
const DEFAULT_RUN_SPEED = 4.2;
const DEFAULT_STAMINA_SECONDS = 7;

/** A horda surge esta distância atrás do jogador (m), estes segundos depois da entrada. */
const HORDE_START_BEHIND_M = 30;
const HORDE_DELAY_FROM_MENU_S = 3.5;
const HORDE_DELAY_FROM_PORTAL_S = 4.5;
/** Abaixo disso a horda está "em cima" do jogador e drena a vida (m, HP/s). */
const CAUGHT_GAP_M = 0.9;
const CAUGHT_DRAIN_PER_S = 120;
/** Distância em que a horda passa a pesar na fita/câmera/som (m). */
const DREAD_RANGE_M = 30;

/** Tropeço: correndo contra um obstáculo (velocidade baixa com W pressionado). */
const STUMBLE_SPEED = 1.3;
const STUMBLE_DETECT_S = 0.15;
const STUMBLE_SLOW_S = 0.7;
const STUMBLE_SPEED_MUL = 0.45;
/** Olhar para trás custa velocidade. */
const LOOK_BACK_SLOWDOWN = 0.3;

const PICKUP_STAMINA: Record<PickupKind, number> = { water: 0.6, bar: 0.45 };
const PICKUP_HEAL = 10;
const PICKUP_TOAST: Record<PickupKind, string> = {
  water: 'ÁGUA DE AMÊNDOA — FÔLEGO +60%',
  bar: 'BARRA DE ENERGIA — FÔLEGO +45%',
};

const SPAWN_Z = -1;

/** Level !: corredor de hospital de 10 km com a horda atrás. */
export class RunMode implements LevelMode {
  readonly isRun = true;
  readonly currentLevel = '!' as const;
  readonly zone = 1;
  private corridor: RunLevel | null = null;
  private horde: Horde | null = null;
  private hordeVoice: LoopHandle | null = null;
  private hordeStartAt = Infinity;
  private stumbleTimer = 0;
  private slowTime = 0;
  private gap = Infinity;
  private readonly pickups: PickupKind[] = [];
  private readonly hordeSoundPos = new THREE.Vector3();

  constructor(
    private readonly s: Services,
    private readonly host: ModeHost,
  ) {
    // A horda é criada uma vez, no carregamento (seus shaders são pré-compilados junto)
    this.horde = new Horde();
    s.scene.add(this.horde.group);
  }

  /** Objetos a renderizar no aquecimento de shaders. */
  get warmupObjects(): THREE.Object3D[] {
    return this.horde ? [this.horde.group] : [];
  }

  get active(): boolean {
    return this.corridor !== null;
  }

  /** Troca o mundo em chunks pelo corredor (sem a horda ainda). Retorna false se já estava. */
  enter(): boolean {
    if (this.corridor) return false;
    const { world, scene, physics, lights } = this.s;
    world.suspend();
    lights.gentle = null;
    lights.blackout.active = false;
    this.corridor = new RunLevel(scene, physics, lights, world.materials);
    this.corridor.update(0);
    if (!this.horde) {
      this.horde = new Horde();
      scene.add(this.horde.group);
    }
    this.horde.active = false;
    this.horde.group.visible = false;
    this.horde.attachStrobe(lights.borrowLight());
    this.s.environment.applyRun();
    physics.refreshQueries();
    return true;
  }

  exit(): void {
    if (!this.corridor) return;
    const { player, audio, hud, world } = this.s;
    this.corridor.dispose();
    this.corridor = null;
    if (this.horde) {
      this.horde.active = false;
      this.horde.group.visible = false;
      this.horde.attachStrobe(null);
    }
    this.s.lights.returnLight();
    this.hordeVoice?.setGain(0, 0.3);
    audio.setSiren(0);
    player.runSpeed = DEFAULT_RUN_SPEED;
    player.staminaSeconds = DEFAULT_STAMINA_SECONDS;
    player.bobScale = 1;
    player.speedMul = 1;
    hud.setShake(0);
    world.suspended = false;
  }

  /** Jogador no início do corredor, configurado para correr. */
  startPlay(): void {
    this.enter();
    const { player, flashlight, audio } = this.s;
    player.teleport(0, SPAWN_Z);
    player.setYaw(0);
    player.runSpeed = RUN_SPEED;
    player.staminaSeconds = RUN_STAMINA_SECONDS;
    player.bobScale = RUN_BOB_SCALE;
    player.stamina = 1;
    flashlight.on = false;
    this.hordeStartAt = Infinity;
    this.gap = Infinity;
    audio.setSiren(1);
  }

  /** Depois do cartão de entrada vindo do menu. */
  armHordeFromMenu(): void {
    this.hordeStartAt = this.s.clock.elapsed + HORDE_DELAY_FROM_MENU_S;
  }

  /** Porta de emergência / marca "!": transporte imediato, cartão sobreposto, horda em segundos. */
  startFromPortal(): void {
    const { post, audio, hud, clock } = this.s;
    post.vhs.burst(1);
    post.vhs.glitch(1);
    audio.staticBurst(0.8, 1.2);
    this.startPlay();
    audio.alarm();
    this.hordeStartAt = clock.elapsed + HORDE_DELAY_FROM_PORTAL_S;
    void hud.showLevelCard(LEVEL_CARDS['!'], false, 2200, true);
  }

  /** Para tudo (morte/vitória). */
  silence(fade: number): void {
    this.hordeVoice?.setGain(0, fade);
    this.s.audio.setSiren(0);
  }

  hideHorde(): void {
    this.horde?.group.removeFromParent();
  }

  updateIdle(dt: number): void {
    const { lights, clock, camera, audio, environment } = this.s;
    lights.update(clock.elapsed, camera.position);
    environment.applyRun();
    this.s.post.vhs.heatTarget = 0;
    audio.update(camera, this.zone, lights.illuminance(camera.position), dt);
  }

  updatePlay(dt: number): void {
    const { physics, player, lights, clock, camera, audio, environment, flashlight, hud, post, vitals } = this.s;
    const corridor = this.corridor;
    if (!corridor) return;

    // Horda e contato andam no passo fixo da física: independentes da taxa de quadros
    const alpha = physics.update(dt, (step) => {
      player.fixedUpdate(step);
      this.fixedStep(step);
    });
    player.update(alpha, dt);
    corridor.update(player.position.z);

    lights.update(clock.elapsed, camera.position);
    environment.applyRun();
    post.vhs.heatTarget = 0;
    flashlight.update(dt, physics, camera);
    hud.prompt(null);
    post.vhs.staticTarget += vitals.update(dt);

    this.collectPickups(corridor);
    this.updateStumble(dt);
    this.applyDread(dt);
    audio.update(camera, this.zone, lights.illuminance(player.position), dt);

    // Fim do corredor: a cortina de vapor despeja o jogador numa piscina funda do Level 37 (a horda fica para trás)
    if (player.position.z < -RUN_LENGTH + 1.6 && this.host.state === 'play') this.host.enterLevel37('!');
    // ...ou, na parede esquerda logo antes, a porta verde "EXIT" se abre para uma colina ensolarada do Level 94
    const doorZ = -RUN_LENGTH + EXIT_DOOR_FROM_END;
    if (player.position.x < -RUN_WIDTH / 2 + 0.75 && Math.abs(player.position.z - doorZ) < 0.7 && this.host.state === 'play') this.host.enterLevel94('!');
    // ...ou a porta de saída iluminada na parede direita: em vez de segurança, o pátio silencioso do Level 188
    const litZ = -RUN_LENGTH + LIT_DOOR_FROM_END;
    if (player.position.x > RUN_WIDTH / 2 - 0.75 && Math.abs(player.position.z - litZ) < 0.7 && this.host.state === 'play') this.host.enterLevel188('!');
  }

  onKey(): boolean {
    return false;
  }

  hudExtra(): string {
    return `DISTÂNCIA ${(Math.max(0, -this.s.player.position.z) / 1000).toFixed(3)} / 10 KM`;
  }

  // ------------------------------------------------------------------ partes

  private fixedStep(step: number): void {
    const horde = this.horde;
    if (!horde) return;
    const { player, clock, audio, post, vitals } = this.s;
    const playing = this.host.state === 'play';
    if (!horde.active && playing && clock.elapsed >= this.hordeStartAt) {
      horde.start(player.position.z + HORDE_START_BEHIND_M);
      audio.screech(this.hordeSoundPos.set(0, 1.5, horde.front), true);
      post.vhs.glitch(0.9);
      post.vhs.burst(0.5);
    }
    horde.update(step, player.position.z, player.speed, clock.elapsed);
    this.gap = horde.active ? horde.gap(player.position.z) : Infinity;
    if (horde.active && this.gap < CAUGHT_GAP_M && playing) vitals.drain(CAUGHT_DRAIN_PER_S, step);
  }

  private collectPickups(corridor: RunLevel): void {
    const { player, vitals, audio, hud, clock } = this.s;
    for (const kind of corridor.collect(player.position, clock.elapsed, this.pickups)) {
      player.stamina = Math.min(1, player.stamina + PICKUP_STAMINA[kind]);
      vitals.heal(PICKUP_HEAL);
      audio.drink();
      hud.toast(PICKUP_TOAST[kind]);
    }
  }

  private updateStumble(dt: number): void {
    const { player, audio, post } = this.s;
    const pushingForward = player.enabled && player.input.down('KeyW');
    this.stumbleTimer = pushingForward && player.grounded && player.speed < STUMBLE_SPEED ? this.stumbleTimer + dt : 0;
    if (this.stumbleTimer > STUMBLE_DETECT_S && this.slowTime <= 0) {
      this.slowTime = STUMBLE_SLOW_S;
      this.stumbleTimer = 0;
      player.shake(0.9);
      audio.stumble();
      post.vhs.glitch(0.5);
    }
    this.slowTime -= dt;
    player.speedMul = (this.slowTime > 0 ? STUMBLE_SPEED_MUL : 1) * (1 - LOOK_BACK_SLOWDOWN * player.lookBack);
  }

  /** Pressão da horda: fita, tremor do chão, OSD tremendo e rugido posicional. */
  private applyDread(dt: number): void {
    const { player, post, hud, audio } = this.s;
    const horde = this.horde;
    const proximity = THREE.MathUtils.clamp(1 - this.gap / DREAD_RANGE_M, 0, 1);
    const speedK = Math.min(1, player.speed / RUN_SPEED);
    post.vhs.staticTarget += 0.03 + speedK * 0.06 + proximity * 0.1 + player.lookBack * 0.18;
    post.vhs.trackingTarget += speedK * 0.1 + proximity * 0.15 + player.lookBack * 0.25;
    if (horde?.active) player.shake(dt * (0.25 + proximity * 1.8));
    hud.setShake(speedK * 0.5 + proximity * 0.7);

    if (!audio.running || !horde) return;
    this.hordeVoice ??= audio.loop('horde', this.hordeSoundPos.set(0, 1, horde.front));
    this.hordeVoice.setPosition(this.hordeSoundPos.set(0, 1.2, horde.front + 2));
    this.hordeVoice.setGain(horde.active ? 0.5 + proximity * 1.4 : 0);
  }
}
