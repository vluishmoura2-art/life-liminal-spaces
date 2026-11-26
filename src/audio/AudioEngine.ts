import * as THREE from 'three';
import type { Surface } from '@/world/World';

/** Taxa de atualização dos parâmetros de áudio (Hz): suficiente para o ouvido, evita fila de automações. */
const PARAM_UPDATE_HZ = 20;
/** Além disso a fonte contínua fica muda e para de atualizar posição. */
const AUDIBLE_RADIUS = 32;

/** Estado de uma fonte contínua: o jogo só escreve alvos; o motor aplica a ~20 Hz. */
interface LoopState {
  readonly panner: PannerNode;
  readonly gain: GainNode;
  readonly pos: THREE.Vector3;
  targetGain: number;
  ramp: number;
  appliedGain: number;
  posDirty: boolean;
  stopped: boolean;
}

/** Fonte sonora contínua presa a uma entidade. */
export interface LoopHandle {
  setPosition(p: THREE.Vector3): void;
  setGain(g: number, ramp?: number): void;
  stop(): void;
}

/**
 * Toda a trilha é sintetizada na hora (sem arquivos de áudio):
 * - zumbido das fluorescentes (quente no Level 0, grave e frio no Level 1)
 * - ronco de ventilação, chiado de fita
 * - goteiras e estrondos distantes posicionais (HRTF)
 * - passos em carpete / concreto / poça, com reverb de sala ou de galpão
 * - estalo elétrico do apagão, sons das entidades
 */
export class AudioEngine {
  private ctx!: AudioContext;
  private master!: GainNode;
  private dry!: GainNode;
  private reverbSmall!: GainNode;
  private reverbLarge!: GainNode;
  private noise!: AudioBuffer;
  private humL0!: GainNode;
  private humL1!: GainNode;
  private humL2!: GainNode;
  private water!: GainNode;
  private rumble!: GainNode;
  private humMaster!: GainNode;
  private hiss!: GainNode;
  private motor: GainNode | null = null;
  private siren: GainNode | null = null;
  /** Level 37: reverb de piscina coberta, abafado subaquático e o leito sonoro da água. */
  private reverbPool!: GainNode;
  private muffle!: BiquadFilterNode;
  private poolBed: GainNode | null = null;
  private poolDrone: GainNode | null = null;
  private poolAmount = 0;
  /** Level 94: ao ar livre (quase sem reverb); à noite, zumbido grave e um projetor de filme ao longe. */
  private motionAmount = 0;
  private motionNight = 0;
  private motionBed: GainNode | null = null;
  /** Level 188: zumbido elétrico grave da claraboia e o eco do poço de concreto do pátio. */
  private courtAmount = 0;
  private courtIndoors = 0;
  private courtBed: GainNode | null = null;
  private underwater = false;
  private started = false;
  private zone = 0;
  private nextDrip = 0;
  private nextBang = 30;
  private readonly listenerPos = new THREE.Vector3();
  private readonly loops = new Set<LoopState>();
  private paramClock = 0;
  /** Últimos valores aplicados aos parâmetros globais (evita automações repetidas). */
  private readonly lastParams = new Map<AudioParam, number>();
  private readonly tmpF = new THREE.Vector3();
  private readonly tmpU = new THREE.Vector3();

  get running(): boolean {
    return this.started;
  }

  get now(): number {
    return this.ctx?.currentTime ?? 0;
  }

  /** Precisa ser chamado num gesto do usuário (clique). */
  async start(): Promise<void> {
    if (this.started) return;
    const ctx = new AudioContext();
    this.ctx = ctx;
    await ctx.resume();

    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.ratio.value = 4;
    this.master = ctx.createGain();
    this.master.gain.value = 0.9;
    this.muffle = ctx.createBiquadFilter();
    this.muffle.type = 'lowpass';
    this.muffle.frequency.value = 20000;
    this.muffle.Q.value = 0.5;
    this.master.connect(this.muffle).connect(comp).connect(ctx.destination);

    this.dry = ctx.createGain();
    this.dry.connect(this.master);
    this.reverbSmall = this.makeReverb(1.1, 3.2, 0.35);
    this.reverbLarge = this.makeReverb(4.2, 2.0, 0.55);
    this.reverbPool = this.makeReverb(6.5, 1.5, 0.7);

    this.noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;

    this.buildBeds();
    this.started = true;
  }

  // ------------------------------------------------------------------ estrutura

  private makeReverb(seconds: number, decay: number, level: number): GainNode {
    const ctx = this.ctx;
    const len = Math.floor(ctx.sampleRate * seconds);
    const ir = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = ir.getChannelData(ch);
      for (let i = 0; i < len; i++) {
        // Primeiras reflexões esparsas + cauda difusa
        const tt = i / len;
        const early = i < ctx.sampleRate * 0.08 && Math.random() < 0.004 ? (Math.random() * 2 - 1) * 0.9 : 0;
        data[i] = ((Math.random() * 2 - 1) * Math.pow(1 - tt, decay) + early) * 0.7;
      }
    }
    const conv = ctx.createConvolver();
    conv.buffer = ir;
    const send = ctx.createGain();
    send.gain.value = 0;
    const out = ctx.createGain();
    out.gain.value = level;
    send.connect(conv).connect(out).connect(this.master);
    return send;
  }

  private noiseSource(loop = true): AudioBufferSourceNode {
    const s = this.ctx.createBufferSource();
    s.buffer = this.noise;
    s.loop = loop;
    s.loopStart = Math.random();
    return s;
  }

  private buildBeds(): void {
    const ctx = this.ctx;
    this.humMaster = ctx.createGain();
    this.humMaster.gain.value = 0;
    this.humMaster.connect(this.dry);
    const humSend = ctx.createGain();
    humSend.gain.value = 0.25;
    this.humMaster.connect(humSend);
    humSend.connect(this.reverbSmall);

    // Level 0: zumbido de 120 Hz rico em harmônicos (reator magnético quente e irritante)
    this.humL0 = ctx.createGain();
    this.humL0.connect(this.humMaster);
    for (const [f, g, type] of [
      [120, 0.05, 'sawtooth'],
      [240, 0.02, 'square'],
      [360, 0.012, 'sawtooth'],
    ] as const) {
      const o = ctx.createOscillator();
      o.type = type;
      o.frequency.value = f + (Math.random() - 0.5) * 0.4;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 1800;
      bp.Q.value = 0.4;
      const gn = ctx.createGain();
      gn.gain.value = g;
      o.connect(bp).connect(gn).connect(this.humL0);
      o.start();
    }
    // Level 1: 50/100 Hz grave + chiado agudo de reator velho
    this.humL1 = ctx.createGain();
    this.humL1.gain.value = 0;
    this.humL1.connect(this.humMaster);
    for (const [f, g] of [
      [50, 0.09],
      [100, 0.05],
      [150, 0.015],
    ] as const) {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = f;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 420;
      const gn = ctx.createGain();
      gn.gain.value = g;
      o.connect(lp).connect(gn).connect(this.humL1);
      o.start();
    }
    const whine = ctx.createOscillator();
    whine.frequency.value = 7800;
    const wg = ctx.createGain();
    wg.gain.value = 0.0035;
    whine.connect(wg).connect(this.humL1);
    whine.start();

    // Level 2: fluorescente velha zumbindo áspera
    this.humL2 = ctx.createGain();
    this.humL2.gain.value = 0;
    this.humL2.connect(this.humMaster);
    for (const [f, g] of [
      [60, 0.05],
      [180, 0.03],
    ] as const) {
      const o = ctx.createOscillator();
      o.type = 'square';
      o.frequency.value = f + (Math.random() - 0.5) * 0.6;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 900;
      bp.Q.value = 1.6;
      const gn = ctx.createGain();
      gn.gain.value = g;
      o.connect(bp).connect(gn).connect(this.humL2);
      o.start();
    }

    // Água correndo dentro dos canos: ruído filtrado com gorgolejos lentos
    this.water = ctx.createGain();
    this.water.gain.value = 0;
    const wn = this.noiseSource();
    const wbp = ctx.createBiquadFilter();
    wbp.type = 'bandpass';
    wbp.frequency.value = 520;
    wbp.Q.value = 0.9;
    const wlfo = ctx.createOscillator();
    wlfo.frequency.value = 0.23;
    const wlg = ctx.createGain();
    wlg.gain.value = 260;
    wlfo.connect(wlg).connect(wbp.frequency);
    const gurgle = ctx.createGain();
    const glfo = ctx.createOscillator();
    glfo.frequency.value = 3.1;
    const glg = ctx.createGain();
    glg.gain.value = 0.35;
    gurgle.gain.value = 0.65;
    glfo.connect(glg).connect(gurgle.gain);
    wn.connect(wbp).connect(gurgle).connect(this.water);
    const wsend = ctx.createGain();
    wsend.gain.value = 0.5;
    this.water.connect(this.dry);
    this.water.connect(wsend);
    wsend.connect(this.reverbSmall);
    [wn, wlfo, glfo].forEach((s) => s.start());

    // Ronco de ventilação / prédio enorme
    this.rumble = ctx.createGain();
    this.rumble.gain.value = 0.02;
    const rn = this.noiseSource();
    const rlp = ctx.createBiquadFilter();
    rlp.type = 'lowpass';
    rlp.frequency.value = 140;
    rn.connect(rlp).connect(this.rumble).connect(this.dry);
    rn.start();

    // Chiado de fita (sempre)
    const hiss = this.noiseSource();
    const hhp = ctx.createBiquadFilter();
    hhp.type = 'highpass';
    hhp.frequency.value = 5000;
    const hg = ctx.createGain();
    hg.gain.value = 0.012;
    this.hiss = hg;
    hiss.connect(hhp).connect(hg).connect(this.master);
    hiss.start();
  }

  private panner(pos: THREE.Vector3, ref = 2): PannerNode {
    const p = this.ctx.createPanner();
    p.panningModel = 'HRTF';
    p.distanceModel = 'inverse';
    p.refDistance = ref;
    p.rolloffFactor = 1.1;
    p.maxDistance = 200;
    p.positionX.value = pos.x;
    p.positionY.value = pos.y;
    p.positionZ.value = pos.z;
    return p;
  }

  /** Saída com divisão seca/reverb conforme a zona atual. */
  private out(node: AudioNode, wet = 1): void {
    node.connect(this.dry);
    const s = this.ctx.createGain();
    s.gain.value = wet;
    node.connect(s);
    s.connect(this.poolAmount > 0.5 ? this.reverbPool : this.zone > 0.5 && this.zone < 1.5 ? this.reverbLarge : this.reverbSmall);
  }

  /**
   * Level 37: liga o leito sonoro da piscina (zumbido subaquático suave, água batendo nos azulejos)
   * e o reverb enorme; `underwater` abafa tudo (passa-baixa no master).
   */
  setPool(amount: number, underwater: boolean): void {
    this.poolAmount = amount;
    this.underwater = underwater;
    if (this.started && amount > 0 && !this.poolBed) this.buildPoolBed();
  }

  setMotion(amount: number, night: number): void {
    this.motionAmount = amount;
    this.motionNight = night;
    if (this.started && amount > 0 && !this.motionBed) this.buildMotionBed();
  }

  /** Level 188: `indoors` 0..1 (corredores abafam o zumbido da claraboia). */
  setCourtyard(amount: number, indoors: number): void {
    this.courtAmount = amount;
    this.courtIndoors = indoors;
    if (this.started && amount > 0 && !this.courtBed) this.buildCourtBed();
  }

  private buildCourtBed(): void {
    const ctx = this.ctx;
    this.courtBed = ctx.createGain();
    this.courtBed.gain.value = 0;
    this.courtBed.connect(this.dry);
    // rede elétrica de 50 Hz e harmônicos: o zumbido grave e contínuo da claraboia
    for (const [f, g] of [
      [50, 0.06],
      [100, 0.04],
      [150, 0.014],
      [200, 0.006],
    ] as const) {
      const o = ctx.createOscillator();
      o.frequency.value = f;
      const og = ctx.createGain();
      og.gain.value = g;
      o.connect(og).connect(this.courtBed);
      o.start();
    }
    // chiado elétrico fino (reator velho), pulsando devagar
    const buzz = ctx.createOscillator();
    buzz.type = 'sawtooth';
    buzz.frequency.value = 100;
    const bbp = ctx.createBiquadFilter();
    bbp.type = 'bandpass';
    bbp.frequency.value = 1400;
    bbp.Q.value = 5;
    const bg = ctx.createGain();
    bg.gain.value = 0.006;
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.13;
    const lg = ctx.createGain();
    lg.gain.value = 0.004;
    lfo.connect(lg).connect(bg.gain);
    buzz.connect(bbp).connect(bg).connect(this.courtBed);
    // ar parado do poço: ronco grave
    const n = this.noiseSource();
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 110;
    const ng = ctx.createGain();
    ng.gain.value = 0.28;
    n.connect(lp).connect(ng).connect(this.courtBed);
    const send = ctx.createGain();
    send.gain.value = 0.35;
    bg.connect(send).connect(this.reverbLarge);
    [buzz, lfo, n].forEach((x) => x.start());
  }

  /** Vidro de janela estilhaçando lá no alto e os cacos chovendo no concreto. */
  glassShatter(pos: THREE.Vector3, fallSeconds = 1.2): void {
    if (!this.started) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const p = this.panner(pos, 6);
    const n = this.noiseSource(false);
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 1800;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(1.1, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.7);
    n.connect(hp).connect(g).connect(p);
    n.start(t);
    n.stop(t + 0.75);
    for (let i = 0; i < 26; i++) {
      const at = t + Math.random() * 0.5 + (i > 12 ? fallSeconds + Math.random() * 0.6 : 0);
      const o = ctx.createOscillator();
      o.frequency.value = 3000 + Math.random() * 5000;
      const og = ctx.createGain();
      og.gain.setValueAtTime(0.0001, at);
      og.gain.exponentialRampToValueAtTime(0.18 + Math.random() * 0.2, at + 0.002);
      og.gain.exponentialRampToValueAtTime(0.0005, at + 0.05 + Math.random() * 0.12);
      o.connect(og).connect(p);
      o.start(at);
      o.stop(at + 0.2);
    }
    this.out(p, 1.4);
  }

  /** Imitação abafada de voz humana (Skin-Stealer): sílabas sem sentido, como através de uma parede. */
  muffledVoice(pos: THREE.Vector3, gain = 0.5): void {
    if (!this.started) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const p = this.panner(pos, 2.5);
    const o = ctx.createOscillator();
    o.type = 'sawtooth';
    const base = 95 + Math.random() * 70;
    const syll = 3 + Math.floor(Math.random() * 4);
    let at = t;
    const f1 = ctx.createBiquadFilter();
    f1.type = 'bandpass';
    f1.Q.value = 6;
    const f2 = ctx.createBiquadFilter();
    f2.type = 'bandpass';
    f2.Q.value = 8;
    const env = ctx.createGain();
    env.gain.value = 0.0001;
    for (let i = 0; i < syll; i++) {
      const len = 0.12 + Math.random() * 0.22;
      o.frequency.setValueAtTime(base * (0.8 + Math.random() * 0.5), at);
      o.frequency.linearRampToValueAtTime(base * (0.7 + Math.random() * 0.6), at + len);
      f1.frequency.setValueAtTime(350 + Math.random() * 500, at);
      f2.frequency.setValueAtTime(900 + Math.random() * 1300, at);
      env.gain.setValueAtTime(0.0001, at);
      env.gain.exponentialRampToValueAtTime(gain, at + 0.03);
      env.gain.exponentialRampToValueAtTime(0.0001, at + len);
      at += len + 0.04 + Math.random() * 0.12;
    }
    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(256);
    for (let i = 0; i < 256; i++) curve[i] = Math.tanh(((i / 255) * 2 - 1) * 4);
    shaper.curve = curve;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 1100;
    const mix = ctx.createGain();
    mix.gain.value = 0.6;
    o.connect(f1).connect(mix);
    o.connect(f2).connect(mix);
    mix.connect(shaper).connect(lp).connect(env).connect(p);
    this.out(p, 0.9);
    o.start(t);
    o.stop(at + 0.1);
  }

  private buildMotionBed(): void {
    const ctx = this.ctx;
    this.motionBed = ctx.createGain();
    this.motionBed.gain.value = 0;
    this.motionBed.connect(this.dry);
    // zumbido grave no ar
    const rn = this.noiseSource();
    const rlp = ctx.createBiquadFilter();
    rlp.type = 'lowpass';
    rlp.frequency.value = 95;
    const rg = ctx.createGain();
    rg.gain.value = 0.35;
    rn.connect(rlp).connect(rg).connect(this.motionBed);
    for (const [f, g] of [
      [41, 0.05],
      [61.5, 0.018],
    ] as const) {
      const o = ctx.createOscillator();
      o.frequency.value = f;
      const og = ctx.createGain();
      og.gain.value = g;
      o.connect(og).connect(this.motionBed);
      o.start();
    }
    // projetor de filme antigo rodando longe: tic-tic-tic de 18 Hz + motor
    const pn = this.noiseSource();
    const pbp = ctx.createBiquadFilter();
    pbp.type = 'bandpass';
    pbp.frequency.value = 2600;
    pbp.Q.value = 3;
    const gate = ctx.createGain();
    gate.gain.value = 0;
    const lfo = ctx.createOscillator();
    lfo.type = 'square';
    lfo.frequency.value = 18;
    const lfoG = ctx.createGain();
    lfoG.gain.value = 0.5;
    lfo.connect(lfoG).connect(gate.gain);
    const far = ctx.createBiquadFilter();
    far.type = 'lowpass';
    far.frequency.value = 3200;
    const pg = ctx.createGain();
    pg.gain.value = 0.05;
    pn.connect(pbp).connect(gate).connect(far).connect(pg).connect(this.motionBed);
    const motor = ctx.createOscillator();
    motor.type = 'sawtooth';
    motor.frequency.value = 118;
    const mlp = ctx.createBiquadFilter();
    mlp.type = 'lowpass';
    mlp.frequency.value = 300;
    const mg = ctx.createGain();
    mg.gain.value = 0.008;
    motor.connect(mlp).connect(mg).connect(this.motionBed);
    const send = ctx.createGain();
    send.gain.value = 0.4;
    pg.connect(send).connect(this.reverbLarge);
    [rn, pn, lfo, motor].forEach((n) => n.start());
  }

  /** Passo de uma Animation: estalo seco de madeira ou massinha amassando. */
  clayStep(pos: THREE.Vector3, wood: boolean, gain = 1): void {
    if (!this.started) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const p = this.panner(pos, 3);
    const n = this.noiseSource(false);
    const f = ctx.createBiquadFilter();
    const g = ctx.createGain();
    if (wood) {
      f.type = 'bandpass';
      f.frequency.value = 1400 + Math.random() * 900;
      f.Q.value = 7;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(1.4 * gain, t + 0.002);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.07);
    } else {
      f.type = 'lowpass';
      f.frequency.setValueAtTime(900, t);
      f.frequency.exponentialRampToValueAtTime(180, t + 0.18);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.9 * gain, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
    }
    n.connect(f).connect(g).connect(p);
    this.out(p, 0.5);
    n.start(t);
    n.stop(t + 0.3);
  }

  private buildPoolBed(): void {
    const ctx = this.ctx;
    this.poolBed = ctx.createGain();
    this.poolBed.gain.value = 0;
    this.poolBed.connect(this.dry);
    const send = ctx.createGain();
    send.gain.value = 0.6;
    this.poolBed.connect(send).connect(this.reverbPool);
    // água batendo devagar nas bordas: ruído em banda, volume ondulando
    const lap = this.noiseSource();
    const lbp = ctx.createBiquadFilter();
    lbp.type = 'bandpass';
    lbp.frequency.value = 650;
    lbp.Q.value = 0.7;
    const lg = ctx.createGain();
    lg.gain.value = 0.05;
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.11;
    const lfoG = ctx.createGain();
    lfoG.gain.value = 0.035;
    lfo.connect(lfoG).connect(lg.gain);
    lap.connect(lbp).connect(lg).connect(this.poolBed);
    // zumbido subaquático: grave, quase só sentido
    this.poolDrone = ctx.createGain();
    this.poolDrone.gain.value = 0.5;
    this.poolDrone.connect(this.poolBed);
    const rn = this.noiseSource();
    const rlp = ctx.createBiquadFilter();
    rlp.type = 'lowpass';
    rlp.frequency.value = 170;
    const rg = ctx.createGain();
    rg.gain.value = 0.22;
    rn.connect(rlp).connect(rg).connect(this.poolDrone);
    for (const [f, g] of [
      [49, 0.035],
      [73.6, 0.015],
    ] as const) {
      const o = ctx.createOscillator();
      o.frequency.value = f;
      const og = ctx.createGain();
      og.gain.value = g;
      o.connect(og).connect(this.poolDrone);
      o.start();
    }
    [lap, lfo, rn].forEach((n) => n.start());
  }

  // ------------------------------------------------------------------ atualização

  /**
   * @param zone 0 = Level 0, 1 = Level 1
   * @param lightLevel iluminação perto do jogador (controla o volume do zumbido)
   */
  /** Agenda um alvo para um parâmetro só se ele mudou de verdade. */
  private setParam(param: AudioParam, value: number, timeConstant: number): void {
    const last = this.lastParams.get(param);
    if (last !== undefined && Math.abs(last - value) < 0.002) return;
    this.lastParams.set(param, value);
    param.setTargetAtTime(value, this.ctx.currentTime, timeConstant);
  }

  /** Aplica alvos das fontes contínuas: muda (e congela) as que estão fora do raio auditivo. */
  private applyLoops(): void {
    const r2 = AUDIBLE_RADIUS * AUDIBLE_RADIUS;
    const t = this.ctx.currentTime;
    for (const s of this.loops) {
      if (s.stopped) continue;
      const audible = s.pos.distanceToSquared(this.listenerPos) < r2;
      const g = audible ? s.targetGain : 0;
      if (Math.abs(g - s.appliedGain) > 0.005) {
        s.gain.gain.setTargetAtTime(g, t, s.ramp);
        s.appliedGain = g;
      }
      if (s.posDirty && audible && g > 0.001) {
        s.panner.positionX.setTargetAtTime(s.pos.x, t, 0.05);
        s.panner.positionY.setTargetAtTime(s.pos.y, t, 0.05);
        s.panner.positionZ.setTargetAtTime(s.pos.z, t, 0.05);
        s.posDirty = false;
      }
    }
  }

  update(camera: THREE.Camera, zone: number, lightLevel: number, dt: number): void {
    if (!this.started) return;
    this.zone = zone;
    this.updateAmbientEvents(camera, zone, dt);
    // Parâmetros contínuos só a ~20 Hz
    this.paramClock += dt;
    if (this.paramClock < 1 / PARAM_UPDATE_HZ) return;
    this.paramClock = 0;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const L = ctx.listener;
    camera.getWorldPosition(this.listenerPos);
    camera.getWorldDirection(this.tmpF);
    this.tmpU.set(0, 1, 0).applyQuaternion(camera.quaternion);
    L.positionX.setTargetAtTime(this.listenerPos.x, t, 0.03);
    L.positionY.setTargetAtTime(this.listenerPos.y, t, 0.03);
    L.positionZ.setTargetAtTime(this.listenerPos.z, t, 0.03);
    L.forwardX.setTargetAtTime(this.tmpF.x, t, 0.03);
    L.forwardY.setTargetAtTime(this.tmpF.y, t, 0.03);
    L.forwardZ.setTargetAtTime(this.tmpF.z, t, 0.03);
    L.upX.setTargetAtTime(this.tmpU.x, t, 0.03);
    L.upY.setTargetAtTime(this.tmpU.y, t, 0.03);
    L.upZ.setTargetAtTime(this.tmpU.z, t, 0.03);
    this.applyLoops();

    const pool = this.poolAmount;
    const motion = this.motionAmount;
    const court = this.courtAmount;
    const dryLand = Math.max(0, 1 - pool - motion - court);
    const hum = Math.min(1, lightLevel * 1.3) * dryLand;
    // pesos de cada nível (zona 0..2)
    const w0 = Math.max(0, 1 - zone);
    const w1 = Math.max(0, 1 - Math.abs(zone - 1));
    const w2 = Math.max(0, Math.min(1, zone - 1));
    this.setParam(this.humMaster.gain, hum * 0.55, 0.08);
    this.setParam(this.humL0.gain, w0, 0.5);
    this.setParam(this.humL1.gain, w1, 0.5);
    this.setParam(this.humL2.gain, w2, 0.5);
    this.setParam(this.water.gain, w2 * 0.12 * dryLand, 1);
    this.setParam(this.rumble.gain, (0.012 + w1 * 0.03 + w2 * 0.045) * dryLand + pool * 0.006, 1);
    // galpão enorme só no Level 1; túneis estreitos voltam ao reverb curto (e mais molhado)
    this.setParam(this.reverbSmall.gain, (w0 + w2 * 1.4) * dryLand + motion * 0.12, 0.5);
    this.setParam(this.reverbLarge.gain, w1 * dryLand + court * (1.1 - this.courtIndoors * 0.6), 0.5);
    // Level 37: salões de azulejo ecoando por segundos; debaixo d'água, tudo abafado
    this.setParam(this.reverbPool.gain, pool * (this.underwater ? 0.5 : 1.15), 0.4);
    this.setParam(this.muffle.frequency, this.underwater ? 480 : 20000, 0.06);
    if (this.poolBed) this.setParam(this.poolBed.gain, pool * (this.underwater ? 1.6 : 0.55), 0.5);
    if (this.poolDrone) this.setParam(this.poolDrone.gain, this.underwater ? 1.4 : 0.45, 0.3);
    // dia: silêncio artificial; noite: zumbido e projetor
    if (this.motionBed) this.setParam(this.motionBed.gain, motion * this.motionNight, 1.5);
    // Level 188: o zumbido da claraboia domina o pátio; nos corredores fica abafado
    if (this.courtBed) this.setParam(this.courtBed.gain, court * (1 - this.courtIndoors * 0.6), 0.8);
  }

  /** Eventos esporádicos (goteiras, estrondos distantes): avaliados a cada quadro, mas raros. */
  private updateAmbientEvents(camera: THREE.Camera, zone: number, dt: number): void {
    camera.getWorldPosition(this.listenerPos);

    this.nextDrip -= dt;
    if (this.motionAmount > 0.5) return; // Level 94: nem pingo, nem vento, nem pássaro
    // Level 188: pingos raros dos ralos e das calhas, ecoando no poço de concreto
    if (this.courtAmount > 0.5) {
      if (this.nextDrip <= 0) {
        this.nextDrip = 2 + Math.random() * 7;
        const a = Math.random() * Math.PI * 2;
        const r = 5 + Math.random() * 25;
        this.drip(this.tmpF.set(this.listenerPos.x + Math.cos(a) * r, 0.3 + Math.random() * 3, this.listenerPos.z + Math.sin(a) * r));
      }
      return;
    }
    // Level 37: pingos raros, longe, ecoando pelos salões
    if (this.poolAmount > 0.5) {
      if (this.nextDrip <= 0) {
        this.nextDrip = 1.2 + Math.random() * 5;
        const a = Math.random() * Math.PI * 2;
        const r = 8 + Math.random() * 30;
        this.drip(this.tmpF.set(this.listenerPos.x + Math.cos(a) * r, 1 + Math.random() * 6, this.listenerPos.z + Math.sin(a) * r));
      }
      return;
    }
    // Goteiras ao redor (mais frequentes no Level 1, raras e abafadas no Level 0)
    if (this.nextDrip <= 0) {
      this.nextDrip = zone > 1.4 ? 0.25 + Math.random() * 1.4 : zone > 0.3 ? 0.6 + Math.random() * 3.5 : 6 + Math.random() * 14;
      const a = Math.random() * Math.PI * 2;
      const r = 3 + Math.random() * 18;
      this.drip(this.tmpF.set(this.listenerPos.x + Math.cos(a) * r, 2 + Math.random() * 2, this.listenerPos.z + Math.sin(a) * r));
    }
    if (zone > 0.6) {
      this.nextBang -= dt * (zone > 1.4 ? 1.6 : 1);
      if (this.nextBang <= 0) {
        this.nextBang = 35 + Math.random() * 80;
        this.distantBang();
      }
    }
  }

  // ------------------------------------------------------------------ efeitos

  drip(pos: THREE.Vector3): void {
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const o = ctx.createOscillator();
    o.type = 'sine';
    const f = 1400 + Math.random() * 1600;
    o.frequency.setValueAtTime(f, t);
    o.frequency.exponentialRampToValueAtTime(f * 0.35, t + 0.06);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.25, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
    const p = this.panner(pos, 3);
    o.connect(g).connect(p);
    this.out(p, 1.4);
    o.start(t);
    o.stop(t + 0.15);
  }

  footstep(surface: Surface, run: boolean): void {
    if (!this.started) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const vel = (run ? 1 : 0.6) * (0.85 + Math.random() * 0.3);
    if (surface === 'wade' || surface === 'swim') {
      this.slosh(surface === 'swim', vel);
      return;
    }
    // impacto (calcanhar)
    const s = this.noiseSource(false);
    const f = ctx.createBiquadFilter();
    const g = ctx.createGain();
    if (surface === 'grass') {
      // grama sintética seca: estalo curto e abafado
      f.type = 'highpass';
      f.frequency.value = 1500 + Math.random() * 600;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.22 * vel, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.09);
    } else if (surface === 'asphalt' || surface === 'wood') {
      f.type = 'bandpass';
      f.frequency.value = surface === 'wood' ? 900 + Math.random() * 300 : 1900 + Math.random() * 500;
      f.Q.value = surface === 'wood' ? 2.5 : 1.2;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.45 * vel, t + 0.003);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.06);
    } else if (surface === 'tile') {
      // azulejo molhado: estalo agudo e limpo
      f.type = 'bandpass';
      f.frequency.value = 2600 + Math.random() * 900;
      f.Q.value = 1.6;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.5 * vel, t + 0.002);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.05);
    } else if (surface === 'carpet') {
      f.type = 'lowpass';
      f.frequency.value = 500 + Math.random() * 150;
      g.gain.setValueAtTime(0.35 * vel, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.09);
    } else {
      f.type = 'bandpass';
      f.frequency.value = 1700 + Math.random() * 700;
      f.Q.value = 1.1;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.55 * vel, t + 0.003);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.07);
    }
    s.connect(f).connect(g);
    this.out(g, surface === 'carpet' ? 0.2 : 0.9);
    s.start(t);
    s.stop(t + 0.15);
    // corpo grave do passo
    const o = ctx.createOscillator();
    o.frequency.setValueAtTime(90, t);
    o.frequency.exponentialRampToValueAtTime(45, t + 0.08);
    const og = ctx.createGain();
    og.gain.setValueAtTime(0.25 * vel, t);
    og.gain.exponentialRampToValueAtTime(0.001, t + 0.1);
    o.connect(og);
    this.out(og, 0.3);
    o.start(t);
    o.stop(t + 0.12);
    // grade metálica: clang com ressonância
    if (surface === 'metal') {
      for (const f of [620 + Math.random() * 80, 1450 + Math.random() * 200, 2900]) {
        const o2 = ctx.createOscillator();
        o2.type = 'triangle';
        o2.frequency.value = f;
        const g2 = ctx.createGain();
        g2.gain.setValueAtTime(0.09 * vel, t);
        g2.gain.exponentialRampToValueAtTime(0.0005, t + 0.35);
        o2.connect(g2);
        this.out(g2, 0.9);
        o2.start(t);
        o2.stop(t + 0.4);
      }
    }
    // respingo em poça
    if (surface === 'wet') {
      const w = this.noiseSource(false);
      const wf = ctx.createBiquadFilter();
      wf.type = 'bandpass';
      wf.frequency.setValueAtTime(900, t + 0.01);
      wf.frequency.exponentialRampToValueAtTime(3500, t + 0.18);
      wf.Q.value = 2;
      const wg = ctx.createGain();
      wg.gain.setValueAtTime(0.0001, t);
      wg.gain.exponentialRampToValueAtTime(0.5 * vel, t + 0.02);
      wg.gain.exponentialRampToValueAtTime(0.001, t + 0.32);
      w.connect(wf).connect(wg);
      this.out(wg, 0.8);
      w.start(t);
      w.stop(t + 0.4);
    }
  }

  /** Passo dentro d'água (perna empurrando a água) ou braçada nadando. */
  private slosh(swim: boolean, vel: number): void {
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const n = this.noiseSource(false);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = swim ? 1.2 : 0.9;
    bp.frequency.setValueAtTime(swim ? 380 : 520, t);
    bp.frequency.exponentialRampToValueAtTime(swim ? 1100 : 2400, t + (swim ? 0.45 : 0.25));
    const g = ctx.createGain();
    const dur = swim ? 0.75 : 0.5;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime((swim ? 0.3 : 0.55) * vel, t + (swim ? 0.12 : 0.04));
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    n.connect(bp).connect(g);
    this.out(g, 1.1);
    n.start(t);
    n.stop(t + dur + 0.05);
    // gotas caindo de volta
    for (let i = 0; i < (swim ? 2 : 3); i++) {
      const at = t + 0.12 + Math.random() * 0.3;
      const o = ctx.createOscillator();
      const f = 700 + Math.random() * 1400;
      o.frequency.setValueAtTime(f, at);
      o.frequency.exponentialRampToValueAtTime(f * 1.8, at + 0.04);
      const og = ctx.createGain();
      og.gain.setValueAtTime(0.0001, at);
      og.gain.exponentialRampToValueAtTime(0.05 * vel, at + 0.005);
      og.gain.exponentialRampToValueAtTime(0.0001, at + 0.06);
      o.connect(og);
      this.out(og, 1.2);
      o.start(at);
      o.stop(at + 0.08);
    }
  }

  /** Mergulho/queda na água: estouro grave + espuma + bolhas. */
  splash(strength: number): void {
    if (!this.started) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const k = Math.min(1.5, strength);
    const n = this.noiseSource(false);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(5000, t);
    lp.frequency.exponentialRampToValueAtTime(500, t + 0.9);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.9 * k, t + 0.015);
    g.gain.exponentialRampToValueAtTime(0.001, t + 1.1);
    n.connect(lp).connect(g);
    this.out(g, 1.3);
    n.start(t);
    n.stop(t + 1.2);
    const o = ctx.createOscillator();
    o.frequency.setValueAtTime(140, t);
    o.frequency.exponentialRampToValueAtTime(40, t + 0.3);
    const og = ctx.createGain();
    og.gain.setValueAtTime(0.6 * k, t);
    og.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
    o.connect(og).connect(this.dry);
    o.start(t);
    o.stop(t + 0.4);
    this.bubbles(6);
  }

  /** Bolhas subindo (mergulhar, ficar sem fôlego). */
  bubbles(count = 4): void {
    if (!this.started) return;
    const ctx = this.ctx;
    for (let i = 0; i < count; i++) {
      const t = ctx.currentTime + 0.1 + Math.random() * 0.6;
      const o = ctx.createOscillator();
      const f = 250 + Math.random() * 500;
      o.frequency.setValueAtTime(f, t);
      o.frequency.exponentialRampToValueAtTime(f * 2.2, t + 0.07);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.09, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.09);
      o.connect(g);
      this.out(g, 0.8);
      o.start(t);
      o.stop(t + 0.1);
    }
  }

  /** O Watcher sumindo: um sopro abafado ao longe (quase não se ouve). */
  whoosh(pos: THREE.Vector3): void {
    if (!this.started) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const n = this.noiseSource(false);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = 2.5;
    bp.frequency.setValueAtTime(900, t);
    bp.frequency.exponentialRampToValueAtTime(220, t + 1.4);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.35, t + 0.5);
    g.gain.exponentialRampToValueAtTime(0.001, t + 1.6);
    const p = this.panner(pos, 4);
    n.connect(bp).connect(g).connect(p);
    this.out(p, 1.5);
    n.start(t);
    n.stop(t + 1.7);
  }

  /** Estalo forte do disjuntor + baque grave; o zumbido some junto com as luzes. */
  blackoutPop(): void {
    if (!this.started) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const s = this.noiseSource(false);
    const g = ctx.createGain();
    g.gain.setValueAtTime(1.2, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 600;
    s.connect(hp).connect(g);
    this.out(g, 1.6);
    s.start(t);
    s.stop(t + 0.2);
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(70, t);
    o.frequency.exponentialRampToValueAtTime(28, t + 0.6);
    const og = ctx.createGain();
    og.gain.setValueAtTime(0.9, t);
    og.gain.exponentialRampToValueAtTime(0.001, t + 0.9);
    o.connect(og);
    this.out(og, 1.2);
    o.start(t);
    o.stop(t + 1);
    // relés desarmando em cascata pelo prédio
    for (let i = 0; i < 4; i++) this.click(t + 0.25 + i * (0.18 + Math.random() * 0.25), 0.3 / (i + 1));
  }

  /** Reatores tentando religar: estalos + zumbido subindo. */
  restoreFlicker(duration: number): void {
    if (!this.started) return;
    const t = this.ctx.currentTime;
    for (let i = 0; i < 9; i++) this.click(t + Math.random() * duration, 0.12 + Math.random() * 0.15);
  }

  private click(at: number, gain: number): void {
    const ctx = this.ctx;
    const s = this.noiseSource(false);
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, at);
    g.gain.exponentialRampToValueAtTime(0.001, at + 0.02);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 2500;
    s.connect(bp).connect(g);
    this.out(g, 1.2);
    s.start(at);
    s.stop(at + 0.05);
  }

  /** Porta metálica batendo em algum lugar muito longe. */
  distantBang(): void {
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const a = Math.random() * Math.PI * 2;
    const pos = this.tmpU.set(this.listenerPos.x + Math.cos(a) * 60, 2, this.listenerPos.z + Math.sin(a) * 60);
    const p = this.panner(pos, 6);
    const s = this.noiseSource(false);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 380;
    const g = ctx.createGain();
    g.gain.setValueAtTime(2.2, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.7);
    s.connect(lp).connect(g).connect(p);
    const ring = ctx.createOscillator();
    ring.frequency.value = 180 + Math.random() * 60;
    const rg = ctx.createGain();
    rg.gain.setValueAtTime(0.3, t);
    rg.gain.exponentialRampToValueAtTime(0.001, t + 1.4);
    ring.connect(rg).connect(p);
    this.out(p, 3);
    s.start(t);
    s.stop(t + 0.8);
    ring.start(t);
    ring.stop(t + 1.5);
  }

  /** Volume do chiado de fita (mais alto nas telas de terminal). */
  setHiss(level: number): void {
    if (this.started) this.hiss.gain.setTargetAtTime(level, this.ctx.currentTime, 0.3);
  }

  // ------------------------------------------------------------------ menu (botões de videocassete)

  /** Tique seco de tecla de VCR ao passar o mouse. */
  uiHover(): void {
    if (!this.started) return;
    const t = this.ctx.currentTime;
    this.mechClick(t, 0.22, 3400);
    this.mechClick(t + 0.018, 0.08, 1800);
  }

  /** "Clunk" de botão de videocassete: tecla afundando, trava e o motor puxando a fita. */
  uiSelect(): void {
    if (!this.started) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    this.mechClick(t, 0.45, 2200);
    this.mechClick(t + 0.07, 0.35, 900);
    const o = ctx.createOscillator();
    o.type = 'sawtooth';
    o.frequency.setValueAtTime(55, t + 0.08);
    o.frequency.exponentialRampToValueAtTime(140, t + 0.45);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 600;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t + 0.08);
    g.gain.exponentialRampToValueAtTime(0.12, t + 0.15);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.55);
    o.connect(lp).connect(g).connect(this.dry);
    o.start(t + 0.08);
    o.stop(t + 0.6);
  }

  uiBack(): void {
    if (!this.started) return;
    const t = this.ctx.currentTime;
    this.mechClick(t, 0.35, 1400);
    this.mechClick(t + 0.05, 0.2, 2600);
  }

  private mechClick(at: number, gain: number, freq: number): void {
    const ctx = this.ctx;
    const s = this.noiseSource(false);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = freq;
    bp.Q.value = 3;
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, at);
    g.gain.exponentialRampToValueAtTime(0.001, at + 0.03);
    s.connect(bp).connect(g).connect(this.dry);
    s.start(at);
    s.stop(at + 0.05);
    const o = ctx.createOscillator();
    o.frequency.setValueAtTime(freq * 0.05, at);
    o.frequency.exponentialRampToValueAtTime(40, at + 0.04);
    const og = ctx.createGain();
    og.gain.setValueAtTime(gain * 0.5, at);
    og.gain.exponentialRampToValueAtTime(0.001, at + 0.05);
    o.connect(og).connect(this.dry);
    o.start(at);
    o.stop(at + 0.06);
  }

  /** Motor/cabeçote do videocassete girando (menu). */
  setTapeMotor(on: boolean): void {
    if (!this.started) return;
    const ctx = this.ctx;
    if (!this.motor) {
      const o = ctx.createOscillator();
      o.type = 'triangle';
      o.frequency.value = 29.97; // giro do cabeçote
      const o2 = ctx.createOscillator();
      o2.frequency.value = 1800;
      const lfo = ctx.createOscillator();
      lfo.frequency.value = 0.5;
      const lg = ctx.createGain();
      lg.gain.value = 6;
      lfo.connect(lg).connect(o2.frequency);
      const g2 = ctx.createGain();
      g2.gain.value = 0.006;
      const g = ctx.createGain();
      g.gain.value = 0;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 200;
      o.connect(lp).connect(g);
      o2.connect(g2).connect(g);
      g.connect(this.master);
      [o, o2, lfo].forEach((x) => x.start());
      this.motor = g;
    }
    this.motor.gain.setTargetAtTime(on ? 0.35 : 0, ctx.currentTime, 0.4);
  }

  /** Sirene de alarme hospitalar (uivo subindo e descendo), com eco longo. 0 desliga. */
  setSiren(level: number): void {
    if (!this.started) return;
    const ctx = this.ctx;
    if (!this.siren) {
      const out = ctx.createGain();
      out.gain.value = 0;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 1100;
      bp.Q.value = 0.6;
      const lfo = ctx.createOscillator();
      lfo.type = 'triangle';
      lfo.frequency.value = 0.42;
      const lg = ctx.createGain();
      lg.gain.value = 260;
      for (const [base, type] of [
        [760, 'sawtooth'],
        [763, 'square'],
      ] as const) {
        const o = ctx.createOscillator();
        o.type = type;
        o.frequency.value = base;
        lfo.connect(lg).connect(o.frequency);
        o.connect(bp);
        o.start();
      }
      lfo.start();
      bp.connect(out);
      out.connect(this.dry);
      const send = ctx.createGain();
      send.gain.value = 1.4;
      out.connect(send);
      send.connect(this.reverbLarge);
      this.siren = out;
    }
    this.siren.gain.setTargetAtTime(level * 0.07, ctx.currentTime, 0.3);
  }

  /** Bipes de alerta vermelho (cartão do Level !). */
  alarm(): void {
    if (!this.started) return;
    const ctx = this.ctx;
    for (let i = 0; i < 6; i++) {
      const t = ctx.currentTime + i * 0.28;
      const o = ctx.createOscillator();
      o.type = 'square';
      o.frequency.value = i % 2 ? 780 : 980;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.22, t + 0.01);
      g.gain.setValueAtTime(0.22, t + 0.14);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.17);
      o.connect(g).connect(this.dry);
      o.start(t);
      o.stop(t + 0.2);
    }
  }

  /** Impacto de tropeço / queda. */
  stumble(): void {
    if (!this.started) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const s = this.noiseSource(false);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 700;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.9, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.25);
    s.connect(lp).connect(g);
    this.out(g, 0.8);
    s.start(t);
    s.stop(t + 0.3);
    this.mechClick(t + 0.02, 0.4, 900);
  }

  flashlightClick(): void {
    if (this.started) this.click(this.ctx.currentTime, 0.35);
  }

  typeTick(): void {
    if (!this.started) return;
    this.click(this.ctx.currentTime, 0.05 + Math.random() * 0.03);
  }

  pickup(): void {
    if (!this.started) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    // tampa de caixote rangendo + coisa batendo dentro
    const s = this.noiseSource(false);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(400, t);
    bp.frequency.linearRampToValueAtTime(900, t + 0.5);
    bp.Q.value = 8;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.4, t + 0.1);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.6);
    s.connect(bp).connect(g);
    this.out(g, 0.8);
    s.start(t);
    s.stop(t + 0.7);
  }

  drink(): void {
    if (!this.started) return;
    for (let i = 0; i < 3; i++) {
      const t = this.ctx.currentTime + i * 0.32;
      const o = this.ctx.createOscillator();
      o.frequency.setValueAtTime(220, t);
      o.frequency.exponentialRampToValueAtTime(120, t + 0.15);
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.15, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.2);
      o.connect(g).connect(this.dry);
      o.start(t);
      o.stop(t + 0.22);
    }
  }

  /** Rajada de estática (dano, Smiler, glitch). */
  staticBurst(gain: number, seconds = 0.6): void {
    if (!this.started) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const s = this.noiseSource(false);
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + seconds);
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 1200;
    s.connect(hp).connect(g).connect(this.master);
    s.start(t);
    s.stop(t + seconds + 0.05);
  }

  hurt(): void {
    if (!this.started) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const o = ctx.createOscillator();
    o.frequency.setValueAtTime(110, t);
    o.frequency.exponentialRampToValueAtTime(35, t + 0.4);
    const g = ctx.createGain();
    g.gain.setValueAtTime(1, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.5);
    o.connect(g).connect(this.dry);
    o.start(t);
    o.stop(t + 0.55);
    this.staticBurst(0.5, 0.5);
  }

  /**
   * Som contínuo posicional para entidades.
   * - 'growl': rosnado grave modulado (Hounds)
   * - 'static': chiado de rádio (Smilers)
   * - 'drone': respiração úmida/estalos (Skin-Stealer)
   */
  loop(kind: 'growl' | 'static' | 'drone' | 'steam' | 'machine' | 'flutter' | 'horde' | 'whine', pos: THREE.Vector3): LoopHandle {
    if (!this.started) return { setPosition() {}, setGain() {}, stop() {} };
    const ctx = this.ctx;
    const p = this.panner(pos, kind === 'static' ? 1.5 : 2.5);
    const gain = ctx.createGain();
    gain.gain.value = 0;
    gain.connect(p);
    this.out(p, 0.6);
    const sources: AudioScheduledSourceNode[] = [];

    if (kind === 'growl') {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = 62;
      const lfo = ctx.createOscillator();
      lfo.frequency.value = 7;
      const lg = ctx.createGain();
      lg.gain.value = 14;
      lfo.connect(lg).connect(o.frequency);
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 380;
      lp.Q.value = 6;
      const n = this.noiseSource();
      const nb = ctx.createBiquadFilter();
      nb.type = 'bandpass';
      nb.frequency.value = 300;
      const ng = ctx.createGain();
      ng.gain.value = 0.5;
      const am = ctx.createGain();
      const amLfo = ctx.createOscillator();
      amLfo.frequency.value = 0.4;
      const amG = ctx.createGain();
      amG.gain.value = 0.5;
      am.gain.value = 0.6;
      amLfo.connect(amG).connect(am.gain);
      o.connect(lp).connect(am);
      n.connect(nb).connect(ng).connect(am);
      am.connect(gain);
      sources.push(o, lfo, n, amLfo);
    } else if (kind === 'static') {
      const n = this.noiseSource();
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 2400;
      bp.Q.value = 0.7;
      const am = ctx.createGain();
      const lfo = ctx.createOscillator();
      lfo.type = 'square';
      lfo.frequency.value = 11;
      const lg = ctx.createGain();
      lg.gain.value = 0.4;
      am.gain.value = 0.6;
      lfo.connect(lg).connect(am.gain);
      n.connect(bp).connect(am).connect(gain);
      sources.push(n, lfo);
    } else if (kind === 'steam') {
      // vapor pressurizado: chiado agudo pulsando
      const n = this.noiseSource();
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 2800;
      const am = ctx.createGain();
      const lfo = ctx.createOscillator();
      lfo.frequency.value = 0.6;
      const lg = ctx.createGain();
      lg.gain.value = 0.35;
      am.gain.value = 0.65;
      lfo.connect(lg).connect(am.gain);
      n.connect(hp).connect(am).connect(gain);
      sources.push(n, lfo);
    } else if (kind === 'machine') {
      // caldeira vibrando: grave pulsante + chocalhar metálico
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = 38;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 220;
      const am = ctx.createGain();
      const lfo = ctx.createOscillator();
      lfo.frequency.value = 2.2;
      const lg = ctx.createGain();
      lg.gain.value = 0.3;
      am.gain.value = 0.7;
      lfo.connect(lg).connect(am.gain);
      const n = this.noiseSource();
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 1900;
      bp.Q.value = 5;
      const ng = ctx.createGain();
      ng.gain.value = 0.12;
      o.connect(lp).connect(am);
      n.connect(bp).connect(ng).connect(am);
      am.connect(gain);
      sources.push(o, lfo, n);
    } else if (kind === 'horde') {
      // pisadas como trovão
      const n = this.noiseSource();
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 230;
      const stomp = ctx.createGain();
      const sl = ctx.createOscillator();
      sl.type = 'square';
      sl.frequency.value = 7.3;
      const sg = ctx.createGain();
      sg.gain.value = 0.45;
      stomp.gain.value = 0.6;
      sl.connect(sg).connect(stomp.gain);
      n.connect(lp).connect(stomp).connect(gain);
      // rosnado coletivo
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = 72;
      const ol = ctx.createOscillator();
      ol.frequency.value = 5.5;
      const olg = ctx.createGain();
      olg.gain.value = 18;
      ol.connect(olg).connect(o.frequency);
      const glp = ctx.createBiquadFilter();
      glp.type = 'lowpass';
      glp.frequency.value = 420;
      const gg = ctx.createGain();
      gg.gain.value = 0.5;
      o.connect(glp).connect(gg).connect(gain);
      // guinchos agudos
      const n2 = this.noiseSource();
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 2600;
      bp.Q.value = 3;
      const sh = ctx.createGain();
      const shl = ctx.createOscillator();
      shl.frequency.value = 1.3;
      const shg = ctx.createGain();
      shg.gain.value = 0.25;
      sh.gain.value = 0.2;
      shl.connect(shg).connect(sh.gain);
      n2.connect(bp).connect(sh).connect(gain);
      sources.push(n, sl, o, ol, n2, shl);
    } else if (kind === 'whine') {
      // canos zumbindo agudo (Level 2 → Level 188): duas senoides batendo + chiado fino
      for (const [f, g] of [
        [2150, 0.25],
        [2163, 0.25],
        [4300, 0.05],
      ] as const) {
        const o = ctx.createOscillator();
        o.frequency.value = f;
        const og = ctx.createGain();
        og.gain.value = g;
        o.connect(og).connect(gain);
        sources.push(o);
      }
      const n = this.noiseSource();
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 2150;
      bp.Q.value = 12;
      const ng = ctx.createGain();
      ng.gain.value = 0.4;
      n.connect(bp).connect(ng).connect(gain);
      sources.push(n);
    } else if (kind === 'flutter') {
      // asas grandes batendo
      const n = this.noiseSource();
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 260;
      bp.Q.value = 0.8;
      const am = ctx.createGain();
      const lfo = ctx.createOscillator();
      lfo.type = 'sawtooth';
      lfo.frequency.value = 14;
      const lg = ctx.createGain();
      lg.gain.value = 0.5;
      am.gain.value = 0.5;
      lfo.connect(lg).connect(am.gain);
      n.connect(bp).connect(am).connect(gain);
      sources.push(n, lfo);
    } else {
      const n = this.noiseSource();
      const lp = ctx.createBiquadFilter();
      lp.type = 'bandpass';
      lp.frequency.value = 700;
      lp.Q.value = 3;
      const am = ctx.createGain();
      const lfo = ctx.createOscillator();
      lfo.frequency.value = 0.35;
      const lg = ctx.createGain();
      lg.gain.value = 0.5;
      am.gain.value = 0.5;
      lfo.connect(lg).connect(am.gain);
      n.connect(lp).connect(am).connect(gain);
      sources.push(n, lfo);
    }
    sources.forEach((s) => s.start());

    const state: LoopState = { panner: p, gain, pos: pos.clone(), targetGain: 0, ramp: 0.2, appliedGain: 0, posDirty: false, stopped: false };
    this.loops.add(state);
    return {
      setPosition: (v) => {
        if (state.pos.distanceToSquared(v) > 0.0004) {
          state.pos.copy(v);
          state.posDirty = true;
        }
      },
      setGain: (g, ramp = 0.2) => {
        state.targetGain = g;
        state.ramp = ramp;
      },
      stop: () => {
        state.stopped = true;
        this.loops.delete(state);
        gain.gain.setTargetAtTime(0, ctx.currentTime, 0.15);
        const at = ctx.currentTime + 1;
        sources.forEach((s) => s.stop(at));
        setTimeout(() => p.disconnect(), 1200);
      },
    };
  }

  /** Grito/rugido curto de ataque, posicional. */
  screech(pos: THREE.Vector3, low = false): void {
    if (!this.started) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const p = this.panner(pos, 3);
    const o = ctx.createOscillator();
    o.type = 'sawtooth';
    const f0 = low ? 90 : 520;
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(f0 * (low ? 1.8 : 2.6), t + 0.25);
    o.frequency.exponentialRampToValueAtTime(f0 * 0.7, t + 0.9);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = low ? 500 : 2000;
    bp.Q.value = 1.5;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.8, t + 0.05);
    g.gain.exponentialRampToValueAtTime(0.001, t + 1);
    o.connect(bp).connect(g).connect(p);
    const n = this.noiseSource(false);
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.4, t);
    ng.gain.exponentialRampToValueAtTime(0.001, t + 0.8);
    n.connect(ng).connect(p);
    this.out(p, 1.2);
    o.start(t);
    o.stop(t + 1.05);
    n.start(t);
    n.stop(t + 0.85);
  }

  /** Passo irregular e pesado (Skin-Stealer), posicional. */
  thud(pos: THREE.Vector3, gain = 0.5): void {
    if (!this.started) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const p = this.panner(pos, 2.5);
    const o = ctx.createOscillator();
    o.frequency.setValueAtTime(80, t);
    o.frequency.exponentialRampToValueAtTime(40, t + 0.1);
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.14);
    o.connect(g).connect(p);
    this.out(p, 0.8);
    o.start(t);
    o.stop(t + 0.16);
    if (Math.random() < 0.4) {
      // estalo de articulação
      const s = this.noiseSource(false);
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 3200;
      bp.Q.value = 4;
      const sg = ctx.createGain();
      sg.gain.setValueAtTime(0.5, t + 0.05);
      sg.gain.exponentialRampToValueAtTime(0.001, t + 0.08);
      s.connect(bp).connect(sg).connect(p);
      s.start(t + 0.05);
      s.stop(t + 0.1);
    }
  }
}
