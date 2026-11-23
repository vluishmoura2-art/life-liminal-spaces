import { Uniform, Vector2 } from 'three';
import type { WebGLRenderer, WebGLRenderTarget } from 'three';
import { Effect, EffectAttribute } from 'postprocessing';
import fragmentShader from '@/shaders/vhs.frag';

/**
 * Efeito de fita VHS. `staticAmount` e `tracking` são alvos; os valores efetivos
 * decaem/sobem suavemente para que picos (Smiler, dano, apagão) não sejam bruscos demais.
 */
export class VHSEffect extends Effect {
  /** Estática "de fundo" pedida pelo jogo neste frame (0..1). */
  staticTarget = 0;
  /** Erro de tracking pedido neste frame (0..1). */
  trackingTarget = 0;
  /** Calor (distorção térmica) pedido neste frame (0..1). */
  heatTarget = 0;

  private readonly uTime = new Uniform(0);
  private readonly uStatic = new Uniform(0);
  private readonly uTracking = new Uniform(0);
  private readonly uChroma = new Uniform(0.0025);
  private readonly uRes = new Uniform(new Vector2(1, 1));
  private readonly uHeat = new Uniform(0);
  private spike = 0;
  private trackingSpike = 0;

  constructor() {
    super('VHSEffect', fragmentShader, {
      attributes: EffectAttribute.CONVOLUTION,
      uniforms: new Map<string, Uniform>(),
    });
    this.uniforms.set('uTime', this.uTime);
    this.uniforms.set('uStatic', this.uStatic);
    this.uniforms.set('uTracking', this.uTracking);
    this.uniforms.set('uChroma', this.uChroma);
    this.uniforms.set('uRes', this.uRes);
    this.uniforms.set('uHeat', this.uHeat);
  }

  /** Pico momentâneo de estática (decai em ~1 s). */
  burst(amount: number): void {
    this.spike = Math.max(this.spike, amount);
  }

  /** Pico de erro de tracking (decai em ~2 s). */
  glitch(amount: number): void {
    this.trackingSpike = Math.max(this.trackingSpike, amount);
  }

  override update(_renderer: WebGLRenderer, _inputBuffer: WebGLRenderTarget, deltaTime?: number): void {
    const dt = deltaTime ?? 1 / 60;
    this.uTime.value += dt;
    this.spike = Math.max(0, this.spike - dt * 1.1);
    this.trackingSpike = Math.max(0, this.trackingSpike - dt * 0.5);
    const targetS = Math.min(1, this.staticTarget + this.spike);
    const targetT = Math.min(1, this.trackingTarget + this.trackingSpike);
    this.uStatic.value += (targetS - this.uStatic.value) * Math.min(1, dt * 10);
    this.uTracking.value += (targetT - this.uTracking.value) * Math.min(1, dt * 6);
    this.uHeat.value += (Math.min(1, this.heatTarget) - this.uHeat.value) * Math.min(1, dt * 1.5);
  }

  override setSize(width: number, height: number): void {
    this.uRes.value.set(width, height);
  }
}
