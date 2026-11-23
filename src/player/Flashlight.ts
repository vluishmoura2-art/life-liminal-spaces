import * as THREE from 'three';
import type { Physics } from '@/physics/Physics';

const RANGE = 24;
const HALF_ANGLE = 0.42;
const BEAM_MAX = 13;
/** Sombra da lanterna: única luz com sombra dinâmica do jogo. */
const SHADOW_MAP_SIZE = 512;

/**
 * Lanterna de mão: SpotLight com sombra + "cookie" (padrão de anel/hotspot estourado de refletor barato)
 * e um cone volumétrico aditivo cujo comprimento é cortado por raycast na primeira parede.
 */
export class Flashlight {
  on = true;
  /** 0..1 */
  battery = 1;
  readonly light: THREE.SpotLight;
  private readonly beam: THREE.Mesh;
  private readonly beamMat: THREE.ShaderMaterial;
  private readonly rig = new THREE.Group();
  private flickerUntil = 0;
  private time = 0;
  private readonly tmp = new THREE.Vector3();
  private readonly dir = new THREE.Vector3();
  private readonly toPoint = new THREE.Vector3();

  constructor(camera: THREE.Camera) {
    this.light = new THREE.SpotLight(0xfff1dc, 70, RANGE, HALF_ANGLE, 0.5, 1.7);
    this.light.castShadow = true;
    this.light.shadow.mapSize.set(SHADOW_MAP_SIZE, SHADOW_MAP_SIZE);
    this.light.shadow.bias = -0.0004;
    this.light.shadow.normalBias = 0.02;
    this.light.shadow.camera.near = 0.15;
    this.light.shadow.camera.far = RANGE;
    this.light.map = makeCookie();

    // Lanterna levemente à direita e abaixo dos olhos: dá sombras visíveis e feixe em perspectiva
    this.rig.position.set(0.2, -0.16, -0.05);
    this.rig.add(this.light);
    this.light.position.set(0, 0, 0);
    this.light.target.position.set(-0.012, 0.01, -1);
    this.rig.add(this.light.target);

    this.beamMat = new THREE.ShaderMaterial({
      uniforms: { uIntensity: { value: 1 }, uTime: { value: 0 } },
      vertexShader: /* glsl */ `
        attribute float along;
        varying float vAlong;
        varying vec3 vNormalV;
        varying vec3 vViewPos;
        void main() {
          vAlong = along; // 0 na lanterna, 1 no fim do cone
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vViewPos = mv.xyz;
          vNormalV = normalize(normalMatrix * normal);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        uniform float uIntensity;
        uniform float uTime;
        varying float vAlong;
        varying vec3 vNormalV;
        varying vec3 vViewPos;
        float hash(vec3 p) { return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }
        void main() {
          float edge = pow(abs(dot(normalize(-vViewPos), normalize(vNormalV))), 1.6);
          float along = pow(1.0 - vAlong, 1.8) * smoothstep(0.0, 0.06, vAlong);
          float dust = 0.85 + 0.15 * hash(floor(vViewPos * 40.0 + uTime * 0.5));
          float a = edge * along * dust * 0.16 * uIntensity;
          gl_FragColor = vec4(vec3(1.0, 0.95, 0.86) * a, a);
        }`,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    // Cone aberto com a ponta na origem, apontando para -Z, comprimento 1 (escalado pelo raycast)
    const r = Math.tan(HALF_ANGLE * 0.85);
    const geo = new THREE.CylinderGeometry(r, 0.02, 1, 32, 8, true);
    geo.translate(0, 0.5, 0); // y: 0 → 1
    geo.rotateX(-Math.PI / 2); // +y → -z
    const pos = geo.getAttribute('position') as THREE.BufferAttribute;
    const along = new Float32Array(pos.count);
    for (let i = 0; i < pos.count; i++) along[i] = -pos.getZ(i);
    geo.setAttribute('along', new THREE.BufferAttribute(along, 1));
    this.beam = new THREE.Mesh(geo, this.beamMat);
    this.beam.frustumCulled = false;
    this.beam.renderOrder = 3;
    this.rig.add(this.beam);
    camera.add(this.rig);
  }

  toggle(): boolean {
    if (this.battery <= 0) {
      this.on = false;
      return false;
    }
    this.on = !this.on;
    return true;
  }

  recharge(): void {
    this.battery = 1;
  }

  /** Faz a lanterna falhar por alguns instantes (sustos, entidades). */
  stutter(seconds: number): void {
    this.flickerUntil = Math.max(this.flickerUntil, this.time + seconds);
  }

  update(dt: number, physics: Physics, camera: THREE.Camera): void {
    this.time += dt;
    if (this.on) this.battery = Math.max(0, this.battery - dt / 900); // ~15 min de carga
    if (this.battery <= 0) this.on = false;

    let k = this.on ? 1 : 0;
    if (this.on && this.battery < 0.15) k *= Math.random() < 0.06 + (0.15 - this.battery) ? 0.15 : 0.75 + this.battery;
    if (this.on && this.time < this.flickerUntil) k *= Math.random() < 0.5 ? 0.05 : 0.6;
    this.light.intensity = 70 * k;
    // A luz continua na cena (contagem de luzes constante = sem recompilar shaders);
    // desligada, só deixa de projetar sombra (variante já pré-compilada no carregamento)
    this.light.castShadow = k > 0;

    // Corta o cone volumétrico na primeira superfície
    camera.getWorldPosition(this.tmp);
    camera.getWorldDirection(this.dir);
    const hit = physics.castRay(this.tmp, this.dir, BEAM_MAX);
    const len = hit ? Math.max(0.5, hit.distance) : BEAM_MAX;
    this.beam.scale.set(len, len, len);
    this.beam.visible = k > 0;
    this.beamMat.uniforms.uIntensity!.value = k * (0.6 + 0.4 * Math.min(1, len / 6));
    this.beamMat.uniforms.uTime!.value = this.time;
  }

  /** A lanterna está iluminando este ponto agora? (cone + alcance + linha de visão) */
  illuminates(point: THREE.Vector3, camera: THREE.Camera, physics: Physics, maxDist = RANGE * 0.8): boolean {
    if (!this.on || this.light.intensity < 5) return false;
    camera.getWorldPosition(this.tmp);
    camera.getWorldDirection(this.dir);
    const to = this.toPoint.copy(point).sub(this.tmp);
    const d = to.length();
    if (d > maxDist) return false;
    if (to.normalize().dot(this.dir) < Math.cos(HALF_ANGLE * 0.9)) return false;
    return physics.lineOfSight(this.tmp, point, 0.5);
  }
}

/** Padrão de luz de lanterna barata: hotspot estourado, anel escuro, halo largo e irregular. */
function makeCookie(): THREE.Texture {
  const s = 256;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = s;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const c = s / 2;
    const g = ctx.createRadialGradient(c, c, 0, c, c, c);
    g.addColorStop(0, 'rgb(255,255,255)');
    g.addColorStop(0.16, 'rgb(255,252,240)');
    g.addColorStop(0.24, 'rgb(150,145,135)');
    g.addColorStop(0.3, 'rgb(190,185,170)');
    g.addColorStop(0.55, 'rgb(95,92,85)');
    g.addColorStop(0.85, 'rgb(35,34,32)');
    g.addColorStop(1, 'rgb(0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, s, s);
    // riscos/sujeira na lente
    ctx.globalCompositeOperation = 'multiply';
    for (let i = 0; i < 40; i++) {
      ctx.fillStyle = `rgba(0,0,0,${Math.random() * 0.12})`;
      ctx.beginPath();
      ctx.arc(Math.random() * s, Math.random() * s, 4 + Math.random() * 18, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
