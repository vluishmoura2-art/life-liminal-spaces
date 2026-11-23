import * as THREE from 'three';

const PARTICLE_COUNT = 520;
/** Lado do cubo de poeira em volta da câmera (m). */
const VOLUME_SIZE = 12;
const MIN_Y = 0.1;
const MAX_Y = 3.0;

/**
 * Poeira flutuando no ar, 100% na GPU: as posições-base são fixas e o shader aplica a deriva
 * e "dá a volta" no volume em torno da câmera. Nenhum buffer é reenviado por quadro.
 * As partículas brilham mais dentro do cone central da visão quando a lanterna está ligada.
 */
export class Dust {
  readonly points: THREE.Points;
  private readonly material: THREE.ShaderMaterial;

  constructor() {
    const base = new Float32Array(PARTICLE_COUNT * 3);
    const drift = new Float32Array(PARTICLE_COUNT * 3);
    const seed = new Float32Array(PARTICLE_COUNT);
    for (let i = 0; i < PARTICLE_COUNT; i++) {
      base[i * 3] = Math.random() * VOLUME_SIZE;
      base[i * 3 + 1] = MIN_Y + Math.random() * (MAX_Y - MIN_Y);
      base[i * 3 + 2] = Math.random() * VOLUME_SIZE;
      drift[i * 3] = (Math.random() - 0.5) * 0.05;
      drift[i * 3 + 1] = (Math.random() - 0.6) * 0.02;
      drift[i * 3 + 2] = (Math.random() - 0.5) * 0.05;
      seed[i] = Math.random();
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(base, 3));
    geo.setAttribute('drift', new THREE.BufferAttribute(drift, 3));
    geo.setAttribute('seed', new THREE.BufferAttribute(seed, 1));
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uLight: { value: 0.5 },
        uBeam: { value: 0 },
        uColor: { value: new THREE.Color(1, 0.95, 0.85) },
        uScale: { value: window.innerHeight * 0.5 },
        uTime: { value: 0 },
        uCenter: { value: new THREE.Vector3() },
      },
      vertexShader: /* glsl */ `
        #define SIZE ${VOLUME_SIZE.toFixed(1)}
        #define MIN_Y ${MIN_Y.toFixed(2)}
        #define RANGE_Y ${(MAX_Y - MIN_Y).toFixed(2)}
        attribute vec3 drift;
        attribute float seed;
        uniform float uScale;
        uniform float uBeam;
        uniform float uTime;
        uniform vec3 uCenter;
        varying float vBright;
        void main() {
          // deriva + turbulência suave, depois "dá a volta" no cubo centrado na câmera
          vec3 p = position + drift * uTime;
          p.x += sin(uTime * 0.3 + seed * 37.0) * 0.6;
          p.y += sin(uTime * 0.5 + seed * 51.0) * 0.4;
          p.z += cos(uTime * 0.27 + seed * 23.0) * 0.6;
          vec3 corner = uCenter - vec3(SIZE * 0.5);
          p.xz = corner.xz + mod(p.xz - corner.xz, SIZE);
          p.y = MIN_Y + mod(p.y - MIN_Y, RANGE_Y);
          vec4 mv = viewMatrix * vec4(p, 1.0);
          float d = -mv.z;
          // dentro do cone central da lanterna a partícula "acende"
          float ang = length(mv.xy / max(d, 0.01));
          float inBeam = uBeam * smoothstep(0.42, 0.1, ang) * smoothstep(9.0, 1.0, d);
          float twinkle = 0.6 + 0.4 * sin(uTime * (1.0 + seed * 2.0) + seed * 40.0);
          vBright = (0.25 + inBeam * 2.5) * twinkle * smoothstep(0.3, 1.2, d) * (1.0 - smoothstep(6.0, 10.0, d));
          gl_PointSize = (0.9 + seed * 1.4) * uScale * 0.012 / max(d, 0.1);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor;
        uniform float uLight;
        varying float vBright;
        void main() {
          float r = length(gl_PointCoord - 0.5);
          float a = smoothstep(0.5, 0.0, r) * vBright * uLight;
          gl_FragColor = vec4(uColor * a, a);
        }`,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.points = new THREE.Points(geo, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = 4;
  }

  /** Só uniforms: custo de CPU constante e desprezível. */
  update(center: THREE.Vector3, time: number, light: number, beam: boolean, color: THREE.Color, viewportHeightPx: number): void {
    const u = this.material.uniforms;
    u.uLight!.value = light;
    u.uBeam!.value = beam ? 1 : 0;
    u.uTime!.value = time;
    u.uScale!.value = viewportHeightPx * 0.5;
    (u.uCenter!.value as THREE.Vector3).copy(center);
    (u.uColor!.value as THREE.Color).copy(color);
  }
}
