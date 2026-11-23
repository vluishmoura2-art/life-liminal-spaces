import * as THREE from 'three';
import { BloomEffect, EffectComposer, EffectPass, RenderPass, ToneMappingEffect, ToneMappingMode } from 'postprocessing';
import { VHSEffect } from './VHSEffect';

/** Bloom em meia resolução: o brilho das fluorescentes é borrado de qualquer jeito. */
const BLOOM_RESOLUTION_SCALE = 0.5;
const BLOOM_MIP_LEVELS = 5;

/**
 * Cadeia mínima: render → (bloom + tone mapping, um passe de composição) → fita VHS (um passe).
 * Sem SMAA: a própria fita (borrão de croma, scanlines, grão) esconde o serrilhado,
 * e o antialias custava 3 passes de tela cheia.
 */
export class PostFX {
  readonly composer: EffectComposer;
  readonly bloom: BloomEffect;
  readonly vhs: VHSEffect;

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera) {
    this.composer = new EffectComposer(renderer, {
      frameBufferType: THREE.HalfFloatType, // HDR até o tone mapping
    });

    // Fluorescentes e o hotspot da lanterna "estouram" como num CCD barato
    this.bloom = new BloomEffect({
      intensity: 1.5,
      luminanceThreshold: 0.72,
      luminanceSmoothing: 0.25,
      mipmapBlur: true,
      radius: 0.75,
      levels: BLOOM_MIP_LEVELS,
      resolutionScale: BLOOM_RESOLUTION_SCALE,
    });
    const toneMapping = new ToneMappingEffect({ mode: ToneMappingMode.AGX });
    this.vhs = new VHSEffect();

    this.composer.addPass(new RenderPass(scene, camera));
    this.composer.addPass(new EffectPass(camera, this.bloom, toneMapping));
    this.composer.addPass(new EffectPass(camera, this.vhs));
  }

  /** Tamanho em pixels CSS; a resolução interna segue o pixel ratio do renderer. */
  setSize(width: number, height: number, pixelRatio: number): void {
    this.composer.setSize(width, height);
    this.vhs.setSize(width * pixelRatio, height * pixelRatio);
  }

  render(dt: number): void {
    this.composer.render(dt);
  }
}
