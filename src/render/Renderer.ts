import * as THREE from 'three';

/**
 * WebGLRenderer configurado para o pipeline do `postprocessing`:
 * - sem antialias nativo (a fita VHS já borra as bordas)
 * - sem tone mapping no renderer (feito pelo ToneMappingEffect)
 * - depth/stencil desligados no canvas: o EffectComposer gerencia seus próprios buffers
 * - sombra PCF simples (a suave custa várias amostras por pixel e some no grão da fita)
 * O pixel ratio é controlado pelo ResolutionScaler.
 */
export function createRenderer(): THREE.WebGLRenderer {
  const renderer = new THREE.WebGLRenderer({
    powerPreference: 'high-performance',
    antialias: false,
    stencil: false,
    depth: false,
  });
  renderer.setPixelRatio(1);
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  document.body.appendChild(renderer.domElement);
  return renderer;
}
