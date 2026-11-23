import type * as THREE from 'three';

/** Meta de tempo por quadro (60 FPS). */
const TARGET_FRAME_MS = 1000 / 60;
/** Acima disso por um tempo: reduz a resolução interna. */
const SLOW_FRAME_MS = TARGET_FRAME_MS * 1.08;
/** Abaixo disso por um tempo: tenta subir a resolução. */
const FAST_FRAME_MS = TARGET_FRAME_MS * 0.78;
const MIN_SCALE = 0.5;
const MAX_SCALE = 1;
const STEP = 0.1;
/** Intervalo mínimo entre trocas (cada troca realoca render targets). */
const COOLDOWN_S = 1.5;
/** Suavização da média móvel do tempo de quadro. */
const SMOOTHING = 0.06;

/**
 * Resolução dinâmica: mede o intervalo real entre quadros e ajusta o pixel ratio interno
 * para manter ~60 FPS. A estética VHS (baixa definição por natureza) disfarça a escala.
 */
export class ResolutionScaler {
  private scale = MAX_SCALE;
  private avgMs = TARGET_FRAME_MS;
  private cooldown = COOLDOWN_S;
  private readonly dpr = Math.min(window.devicePixelRatio || 1, 1.5);

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly onResize: (pixelRatio: number) => void,
  ) {
    this.apply();
  }

  get pixelRatio(): number {
    return this.dpr * this.scale;
  }

  /** Chamar uma vez por quadro com o intervalo real (ms) desde o anterior. */
  sample(frameMs: number, dt: number): void {
    // Quadros muito longos (aba em segundo plano, carregamento) não contam
    if (frameMs > 100) return;
    this.avgMs += (frameMs - this.avgMs) * SMOOTHING;
    this.cooldown -= dt;
    if (this.cooldown > 0) return;
    if (this.avgMs > SLOW_FRAME_MS && this.scale > MIN_SCALE) this.change(-STEP);
    else if (this.avgMs < FAST_FRAME_MS && this.scale < MAX_SCALE) this.change(STEP);
  }

  private change(delta: number): void {
    this.scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, Math.round((this.scale + delta) * 10) / 10));
    this.cooldown = COOLDOWN_S;
    this.apply();
  }

  private apply(): void {
    this.renderer.setPixelRatio(this.pixelRatio);
    this.onResize(this.pixelRatio);
  }
}
