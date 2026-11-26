import * as THREE from 'three';
import { createRenderer } from '@/render/Renderer';
import { PostFX } from '@/render/PostFX';
import { ResolutionScaler } from '@/render/ResolutionScaler';
import { Dust } from '@/render/Dust';
import { initTextureLoader } from '@/render/pbr';
import { warmUpShaders } from '@/render/ShaderWarmup';
import { Physics } from '@/physics/Physics';
import { PlayerController } from '@/player/PlayerController';
import { Flashlight } from '@/player/Flashlight';
import { MaterialLibrary } from '@/world/materials';
import { LightSystem } from '@/world/LightSystem';
import { World } from '@/world/World';
import { AudioEngine } from '@/audio/AudioEngine';
import { Hud, LEVEL_CARDS } from '@/ui/Hud';
import { Menu } from '@/ui/Menu';
import { Director } from '@/entities/Director';
import type { EntityContext, EntityKind } from '@/entities/Entity';
import { ExploreMode } from '@/levels/explore/ExploreMode';
import { RunMode } from '@/levels/RunMode';
import { PoolMode } from '@/levels/PoolMode';
import { MotionMode } from '@/levels/MotionMode';
import { CourtyardMode } from '@/levels/CourtyardMode';
import { COURT_LEVEL_MATERIALS } from '@/court/courtMaterials';
import { MOTION_LEVEL_MATERIALS } from '@/motion/motionMaterials';
import { POOL_LEVEL_MATERIALS, POOL_UNIFORMS } from '@/pool/poolMaterials';
import { WATCHER_WARMUP_MATERIAL } from '@/pool/Watcher';
import { RUN_LEVEL_MATERIALS } from '@/run/RunLevel';
import { SecurityFeed } from '@/levels/SecurityFeed';
import { findCorridorView } from '@/levels/explore/spots';
import type { LevelMode } from '@/levels/LevelMode';
import { Environment } from './Environment';
import { PlayerVitals } from './PlayerVitals';
import { GameClock, type AppState, type ModeHost, type Services } from './Services';
import { HUD_UPDATE_INTERVAL_S, MAX_FRAME_DT, readLaunchOptions, type LaunchOptions, type LevelId } from './config';

const CAMERA_FOV = 72;
const CAMERA_NEAR = 0.05;
const CAMERA_FAR = 140;
/** Espera para gerar o nível novo atrás da estática ao trocar de fita no menu (ms). */
const FEED_SWITCH_DELAY_MS = 120;
const DEBUG_SPAWN_KEYS: Record<string, EntityKind> = { Digit1: 'faceling', Digit2: 'smiler', Digit3: 'hound', Digit4: 'skinstealer', Digit5: 'deathmoth' };

/**
 * Aplicação: monta os serviços, controla as telas (boot → menu → cartão → jogo → pausa/fim),
 * roteia entradas e roda o loop. A lógica de cada nível vive nos modos (ExploreMode, RunMode).
 */
export class Game implements ModeHost {
  state: AppState = 'boot';
  private readonly explore: ExploreMode;
  private readonly runMode: RunMode;
  private readonly poolMode: PoolMode;
  private readonly motionMode: MotionMode;
  private readonly courtMode: CourtyardMode;
  private readonly feed = new SecurityFeed();
  private readonly menu = new Menu();
  private readonly dust = new Dust();
  private readonly timer = new THREE.Timer();
  private readonly scaler: ResolutionScaler;
  private readonly tmp = new THREE.Vector3();
  private feedSwitch: number | null = null;
  private lastFrameTime = 0;
  private hudClock = 0;

  private constructor(
    private readonly s: Services,
    private readonly renderer: THREE.WebGLRenderer,
    private readonly options: LaunchOptions,
  ) {
    this.explore = new ExploreMode(s, this, options);
    this.runMode = new RunMode(s, this);
    this.poolMode = new PoolMode(s, this);
    this.motionMode = new MotionMode(s, this);
    this.courtMode = new CourtyardMode(s, this);
    this.scaler = new ResolutionScaler(renderer, (pixelRatio) => s.post.setSize(window.innerWidth, window.innerHeight, pixelRatio));
  }

  static async create(): Promise<Game> {
    const options = readLaunchOptions(location.search);
    const worldLevel = options.startLevel === 0 || options.startLevel === 1 || options.startLevel === 2 ? options.startLevel : 0;
    const renderer = createRenderer();
    initTextureLoader(renderer);
    const [physics, materials] = await Promise.all([Physics.create(), MaterialLibrary.load(renderer)]);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(CAMERA_FOV, window.innerWidth / window.innerHeight, CAMERA_NEAR, CAMERA_FAR);
    scene.add(camera);
    const lights = new LightSystem(scene);
    const world = new World(scene, physics, lights, materials);
    world.newChunkT = worldLevel;
    // O mundo é gerado uma vez só, pelo ExploreMode.startPlay (aqui só o ponto de nascimento)
    const spawn = world.spawnPoint();

    const clock = new GameClock();
    const audio = new AudioEngine();
    const post = new PostFX(renderer, scene, camera);
    const player = new PlayerController(physics, camera, spawn, renderer.domElement);
    const flashlight = new Flashlight(camera);
    const vitals = new PlayerVitals(clock, audio, post, player, flashlight);
    let game: Game | null = null;
    const entityContext: EntityContext = {
      scene,
      camera,
      player,
      flashlight,
      lights,
      physics,
      audio,
      vhs: post.vhs,
      get elapsed() {
        return clock.elapsed;
      },
      damage: (amount, from) => {
        if (game?.state === 'play') vitals.hit(amount, from);
      },
    };
    const services: Services = {
      scene,
      camera,
      physics,
      world,
      lights,
      player,
      flashlight,
      post,
      audio,
      hud: new Hud(),
      director: new Director(world),
      environment: new Environment(scene),
      vitals,
      clock,
      entityContext,
    };
    game = new Game(services, renderer, options);
    game.init(worldLevel);
    return game;
  }

  // ------------------------------------------------------------------ ModeHost

  enterLevelExclamation(): void {
    this.explore.suspend();
    this.explore.invalidate();
    this.courtMode.exit();
    this.runMode.startFromPortal();
  }

  win(): void {
    this.escape('VOCÊ ESCAPOU', '10,000 KM PERCORRIDOS — FIM DA GRAVAÇÃO');
  }

  escape(title: string, sub: string): void {
    this.endRecording();
    this.runMode.hideHorde();
    this.runMode.silence(0.2);
    this.s.post.vhs.burst(0.8);
    setTimeout(() => this.s.hud.showEnd(title, sub), 600);
  }

  /** Porta úmida (L0), escadaria alagada (L1), escotilha com cano estourado (L2) ou a cortina de vapor no fim do Level !. */
  enterLevel37(from: 0 | 1 | 2 | '!'): void {
    this.explore.suspend();
    this.explore.invalidate();
    this.runMode.exit();
    this.motionMode.exit();
    this.courtMode.exit();
    this.poolMode.startFromPortal(from);
  }

  enterLevel94(from: 0 | 1 | 2 | '!' | 37): void {
    this.explore.suspend();
    this.explore.invalidate();
    this.runMode.exit();
    this.poolMode.exit();
    this.courtMode.exit();
    this.motionMode.startFromPortal(from);
  }

  /** Parede sem papel (L0), elevador de carga (L1), porta de manutenção (L2), casa de brinquedo (94), vidro fosco (37) ou a porta iluminada no fim do Level !. */
  enterLevel188(from: 0 | 1 | 2 | '!' | 37 | 94): void {
    this.explore.suspend();
    this.explore.invalidate();
    this.runMode.exit();
    this.poolMode.exit();
    this.motionMode.exit();
    this.courtMode.startFromPortal(from);
  }

  /** Escada de emergência do Level 188: de volta ao mundo em chunks. */
  leaveCourtyard(to: 1 | 2): void {
    const { post, audio, player } = this.s;
    post.vhs.burst(1);
    post.vhs.glitch(1);
    audio.staticBurst(0.6, 1.4);
    this.courtMode.exit();
    player.teleport(player.position.x, player.position.z, 0.05);
    this.explore.arrive(to);
  }

  /** Porão da casa escura: de volta ao mundo em chunks. */
  leaveMotion(to: 1 | 2): void {
    const { post, audio, player } = this.s;
    post.vhs.burst(1);
    post.vhs.glitch(1);
    audio.staticBurst(0.6, 1.4);
    this.motionMode.exit();
    player.teleport(player.position.x, player.position.z, 0.05);
    this.explore.arrive(to);
  }

  /** Túnel no fundo da piscina: de volta ao mundo em chunks, já no nível de destino. */
  leavePool(to: 1 | 2): void {
    const { post, audio, player } = this.s;
    post.vhs.burst(1);
    post.vhs.glitch(1);
    audio.splash(1);
    audio.staticBurst(0.5, 1.2);
    this.poolMode.exit();
    // pés no nível do piso antes de escolher o ponto de chegada (o teleporte do mundo mantém a altura)
    player.teleport(player.position.x, player.position.z, 0.05);
    this.explore.arrive(to);
  }

  // ------------------------------------------------------------------ inicialização

  private init(worldLevel: 0 | 1 | 2): void {
    const { scene, player, world, audio, hud, vitals } = this.s;
    scene.add(this.dust.points);
    player.onStep = (run) => {
      const { x, z } = player.position;
      audio.footstep(this.mode.surfaceAt?.(x, z) ?? world.surfaceAt(x, z), run);
    };
    hud.onTypeTick = () => audio.typeTick();
    vitals.onDeath = () => this.die();

    this.explore.startPlay(worldLevel, true);
    // Todas as variantes de shader agora, no carregamento — nada de travadas na primeira vez em jogo
    warmUpShaders(this.renderer, scene, this.s.camera, world.materials, [...world.warmupMaterials(), ...RUN_LEVEL_MATERIALS, ...POOL_LEVEL_MATERIALS, WATCHER_WARMUP_MATERIAL, ...MOTION_LEVEL_MATERIALS, ...COURT_LEVEL_MATERIALS], this.s.flashlight.light, [...this.runMode.warmupObjects, this.motionMode.warmupObject]);
    this.bindInput();
    this.bindMenu();
    if (!this.options.skipIntro) this.showFeed(this.options.startLevel);

    this.timer.connect(document);
    this.renderer.setAnimationLoop((t) => this.frame(t));
    if (import.meta.env.DEV) (window as unknown as { __game: Game }).__game = this;

    if (this.options.startLevel === '!' || this.options.startLevel === 37 || this.options.startLevel === 94 || this.options.startLevel === 188) this.startLevel(this.options.startLevel, false, false);
    if (this.options.skipIntro) void this.begin(false);
    else hud.showBoot(true);
  }

  private get mode(): LevelMode {
    return this.runMode.active ? this.runMode : this.poolMode.active ? this.poolMode : this.motionMode.active ? this.motionMode : this.courtMode.active ? this.courtMode : this.explore;
  }

  // ------------------------------------------------------------------ menu e câmera de segurança

  private bindMenu(): void {
    const { audio, hud } = this.s;
    const m = this.menu;
    m.onHover = () => audio.uiHover();
    m.onSelect = () => audio.uiSelect();
    m.onBack = () => audio.uiBack();
    m.onExplore = () => this.startLevel(0, true, true);
    m.onStartLevel = (level) => this.startLevel(level, false, true);
    m.onPreview = (level) => this.previewLevel(level);
    hud.pauseQuitButton.addEventListener('click', (e) => {
      e.stopPropagation();
      window.desktop?.quit();
    });
    hud.pauseMenuButton.addEventListener('click', (e) => {
      e.stopPropagation();
      location.reload();
    });
  }

  /** Fita destacada no arquivo: o sinal da câmera de fundo "pula" para aquele nível atrás da estática. */
  private previewLevel(level: LevelId): void {
    if (level === this.feed.level) return;
    this.s.post.vhs.burst(1);
    this.s.post.vhs.glitch(0.8);
    this.s.audio.staticBurst(0.25, 0.5);
    if (this.feedSwitch !== null) clearTimeout(this.feedSwitch);
    this.feedSwitch = window.setTimeout(() => {
      this.feedSwitch = null;
      this.showFeed(level);
    }, FEED_SWITCH_DELAY_MS);
  }

  /** Gera o nível (se preciso) e aponta a câmera de segurança para um corredor longo. */
  private showFeed(level: LevelId): void {
    const { world, physics, player, lights, audio } = this.s;
    if (level !== 188) this.courtMode.exit();
    if (level === '!') {
      this.poolMode.exit();
      this.motionMode.exit();
      if (this.runMode.enter()) this.explore.invalidate();
      this.feed.aimAtRunCorridor();
      audio.setSiren(0.35);
      return;
    }
    this.runMode.exit();
    if (level === 188) {
      this.poolMode.exit();
      this.motionMode.exit();
      if (this.courtMode.enter('menu')) this.explore.invalidate();
      this.feed.aim(188, this.courtMode.feedSpot());
      return;
    }
    if (level === 37) {
      this.motionMode.exit();
      if (this.poolMode.enter('menu')) this.explore.invalidate();
      this.feed.aim(37, this.poolMode.feedSpot());
      return;
    }
    this.poolMode.exit();
    if (level === 94) {
      if (this.motionMode.enter('menu')) this.explore.invalidate();
      this.feed.aim(94, this.motionMode.feedSpot());
      return;
    }
    this.motionMode.exit();
    this.explore.prepareWorld(level);
    this.feed.aim(level, findCorridorView(world, physics, level));
    player.teleport(this.feed.position.x, this.feed.position.z);
    lights.gentle = lights.nearestFixture(this.feed.pointAhead(6, this.tmp));
  }

  /** Sai do menu (ou da URL) e começa a gravação no nível escolhido. */
  private startLevel(level: LevelId, progression: boolean, withCard: boolean): void {
    this.menu.hide();
    this.s.audio.setTapeMotor(false);
    if (this.feedSwitch !== null) {
      clearTimeout(this.feedSwitch);
      this.feedSwitch = null;
    }
    this.s.clock.tape = 0;
    if (level !== 188) this.courtMode.exit();
    if (level === '!') {
      this.explore.suspend();
      this.poolMode.exit();
      this.motionMode.exit();
      if (this.runMode.enter()) this.explore.invalidate();
      this.runMode.startPlay();
    } else if (level === 37) {
      this.explore.suspend();
      this.runMode.exit();
      this.motionMode.exit();
      if (this.poolMode.active) this.poolMode.exit();
      this.explore.invalidate();
      this.poolMode.startPlay('menu');
    } else if (level === 94) {
      this.explore.suspend();
      this.runMode.exit();
      this.poolMode.exit();
      if (this.motionMode.active) this.motionMode.exit();
      this.explore.invalidate();
      this.motionMode.startPlay('menu');
    } else if (level === 188) {
      this.explore.suspend();
      this.runMode.exit();
      this.poolMode.exit();
      this.motionMode.exit();
      if (this.courtMode.active) this.courtMode.exit();
      this.explore.invalidate();
      this.courtMode.startPlay('menu');
    } else {
      this.runMode.exit();
      this.poolMode.exit();
      this.motionMode.exit();
      this.explore.startPlay(level, progression);
    }
    if (withCard) {
      void this.renderer.domElement.requestPointerLock();
      void this.begin(true);
    }
  }

  // ------------------------------------------------------------------ telas

  private async begin(withCard: boolean): Promise<void> {
    const { post, audio, hud, player } = this.s;
    this.state = 'intro';
    post.vhs.glitch(1);
    post.vhs.burst(0.6);
    if (withCard) {
      const alert = this.mode.isRun;
      audio.setHiss(0.05);
      if (alert) audio.alarm();
      await hud.showLevelCard(LEVEL_CARDS[this.mode.currentLevel], true, alert ? 2200 : 3800, alert);
      audio.setHiss(0.012);
    }
    if (this.mode.isRun) this.runMode.armHordeFromMenu();
    this.state = 'play';
    player.enabled = true;
    hud.setOsdVisible(true);
  }

  private die(): void {
    this.endRecording();
    this.runMode.silence(1.5);
    this.s.post.vhs.burst(1);
    this.s.audio.staticBurst(1.5, 2.5);
    setTimeout(() => this.s.hud.showDead(), 900);
  }

  private endRecording(): void {
    this.state = 'dead';
    this.s.player.enabled = false;
    document.exitPointerLock();
  }

  // ------------------------------------------------------------------ entradas

  private bindInput(): void {
    const { audio, hud, player, flashlight } = this.s;
    const dom = this.renderer.domElement;
    const onClick = async () => {
      if (this.state === 'boot') {
        await audio.start();
        this.state = 'menu';
        hud.showBoot(false);
        hud.setOsdVisible(true);
        this.menu.show();
        audio.setHiss(0.03);
        audio.setTapeMotor(true);
        this.s.post.vhs.glitch(0.9);
        this.s.post.vhs.burst(0.5);
      } else if (this.state === 'paused' || (this.state === 'play' && !document.pointerLockElement)) {
        if (!audio.running) await audio.start();
        void dom.requestPointerLock();
      } else if (this.state === 'dead') location.reload();
    };
    document.addEventListener('click', (e) => {
      if (e.target === dom) void onClick();
    });
    // Só as telas cheias (boot, pausa, sem sinal) recebem clique; o resto do HUD é transparente
    document.querySelectorAll<HTMLElement>('#hud .screen').forEach((el) => el.addEventListener('click', onClick));

    document.addEventListener('pointerlockchange', () => {
      const locked = document.pointerLockElement === dom;
      if (this.state === 'play' && !locked && !this.options.skipIntro) {
        this.state = 'paused';
        player.enabled = false;
        hud.showPause(true);
      } else if (this.state === 'paused' && locked) {
        this.state = 'play';
        player.enabled = true;
        hud.showPause(false);
      }
    });

    window.addEventListener('keydown', (e) => {
      if (this.state !== 'play' || e.repeat) return;
      if (e.code === 'KeyF') {
        if (flashlight.toggle()) audio.flashlightClick();
      } else if (!this.mode.onKey(e.code) && import.meta.env.DEV) this.debugKey(e.code);
    });

    window.addEventListener('resize', () => {
      const { camera, post } = this.s;
      camera.aspect = window.innerWidth / window.innerHeight;
      camera.updateProjectionMatrix();
      this.renderer.setSize(window.innerWidth, window.innerHeight);
      post.setSize(window.innerWidth, window.innerHeight, this.scaler.pixelRatio);
    });
  }

  /** Atalhos de teste (só em `npm run dev`). */
  private debugKey(code: string): void {
    const kind = DEBUG_SPAWN_KEYS[code];
    if (kind && !this.mode.isRun) this.s.director.spawn(kind, this.s.entityContext);
    if (code === 'KeyB' && !this.mode.isRun) this.explore.debugBlackout();
    if (code === 'KeyK' && !this.mode.isRun && !this.poolMode.active) this.enterLevelExclamation();
    if (code === 'KeyP' && !this.poolMode.active && !this.motionMode.active) this.enterLevel37(this.mode.isRun ? '!' : this.explore.currentLevel);
    if (code === 'KeyM' && !this.motionMode.active) this.enterLevel94(this.mode.isRun ? '!' : this.poolMode.active ? 37 : this.explore.currentLevel);
    if (code === 'KeyT' && !this.mode.isRun) this.explore.progression.skipTimer();
    if (code === 'KeyY' && !this.courtMode.active) this.enterLevel188(this.mode.isRun ? '!' : this.poolMode.active ? 37 : this.motionMode.active ? 94 : this.explore.currentLevel);
  }

  // ------------------------------------------------------------------ loop

  private frame(time: number): void {
    const frameMs = this.lastFrameTime ? time - this.lastFrameTime : 0;
    this.lastFrameTime = time;
    this.timer.update(time);
    // Limitado nos dois sentidos: travadas não teleportam nada e relógios fora de ordem não voltam o tempo
    const dt = Math.min(Math.max(this.timer.getDelta(), 0), MAX_FRAME_DT);
    this.scaler.sample(frameMs, dt);

    const { post, clock, camera, flashlight, lights, hud, vitals, player } = this.s;
    post.vhs.staticTarget = 0;
    post.vhs.trackingTarget = 0;

    const inMenu = this.state === 'menu' || this.state === 'boot';
    const playing = this.state === 'play' || this.state === 'intro';
    if (inMenu) {
      clock.elapsed += dt;
      this.feed.apply(camera, clock.elapsed);
      this.mode.updateIdle(dt, this.feed.position);
      flashlight.update(dt, this.s.physics, camera);
      post.vhs.trackingTarget = 0.04;
    } else if (playing) {
      clock.elapsed += dt;
      if (this.state === 'play') clock.tape += dt;
      this.mode.updatePlay(dt);
    }

    POOL_UNIFORMS.uPoolTime.value = clock.elapsed;
    const focus = inMenu ? this.feed.position : player.position;
    this.dust.update(
      camera.position,
      clock.elapsed,
      Math.min(1, 0.25 + lights.illuminance(focus) * 0.5),
      flashlight.on && !inMenu,
      Environment.dustColor(this.mode.zone, this.mode.isRun),
      window.innerHeight * this.scaler.pixelRatio,
    );

    // O OSD (DOM) é caro: reescreve no máximo 10x por segundo
    this.hudClock += dt;
    if (this.hudClock >= HUD_UPDATE_INTERVAL_S) {
      this.hudClock = 0;
      hud.update({
        camLabel: inMenu ? this.feed.label : undefined,
        elapsed: inMenu ? clock.elapsed : clock.tape,
        playing: this.state === 'play',
        battery: flashlight.battery,
        flashlightOn: flashlight.on,
        water: vitals.water,
        health: vitals.health,
        extra: inMenu ? undefined : this.mode.hudExtra(),
      });
    }
    post.render(dt);
    this.menu.drawPreview(this.renderer.domElement);
  }
}
