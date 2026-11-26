import * as THREE from 'three';
import { loadPBRMaterial, type PBROptions } from '@/render/pbr';
import { makePoolLibraryMaterials } from '@/pool/poolMaterials';
import { makeMotionLibraryMaterials } from '@/motion/motionMaterials';
import { makeCourtLibraryMaterials, makeCourtyardEnv } from '@/court/courtMaterials';

/** Metros por repetição de textura (as UVs da geometria já vêm em metros). */
const TILE: Record<string, number> = {
  carpet: 1,
  wallpaper: 1,
  ceilingTile: 3.6, // 6 placas por repetição → placas de 60 cm
  concreteFloor: 2.5,
  concreteWall: 2.5,
  concreteCeiling: 3,
  paintedBrick: 2.2,
  rustMetal: 1.2,
  darkMetal: 1.2,
  paintedMetal: 1.5,
  paintYellow: 1.5,
  ductMetal: 1.5,
  wood: 1.5,
  cardboard: 0.8,
  plastic: 1,
  grimeConcrete: 2.2,
  grimeFloor: 2.5,
  grimeCeiling: 3,
  rustPipe: 1,
  oilyMetal: 1,
  valveRed: 1,
  linoleum: 1.2,
  hospitalWall: 2.5,
  hospitalTile: 3.6,
  hospitalDoor: 1.5,
  emergencyDoor: 1.5,
  mattress: 1,
  oxygen: 1,
};

/** Quantos degraus de transição Level 0 → Level 1 existem para papel de parede/carpete. */
export const BLEND_STEPS = 5;

const YELLOW_WALL = new THREE.Color(0xe0c452);
const DIRTY_GREY_WALL = new THREE.Color(0x8d8c80);
const CARPET_TINT = new THREE.Color(0xd6c89a);
const WET_CARPET_TINT = new THREE.Color(0x7d7660);

export function blendStep(t: number): number {
  return Math.min(BLEND_STEPS - 1, Math.round(t * (BLEND_STEPS - 1)));
}

export class MaterialLibrary {
  private readonly mats = new Map<string, THREE.Material>();

  static async load(renderer: THREE.WebGLRenderer): Promise<MaterialLibrary> {
    const lib = new MaterialLibrary();
    await lib.init(renderer);
    return lib;
  }

  /** Todos os materiais (e variantes instanciadas dos canos) para pré-compilar shaders. */
  allForWarmup(): { standard: THREE.Material[]; instanced: THREE.Material[] } {
    const standard = [...this.mats.values()];
    const instanced = ['rustPipe', 'oilyMetal', 'rustMetal', 'darkMetal'].map((k) => this.instancedCylinder(k));
    return { standard, instanced };
  }

  tile(key: string): number {
    return TILE[key.split(':')[0] ?? key] ?? 1;
  }

  private readonly instancedMats = new Map<string, THREE.Material>();

  /**
   * Variante do material para InstancedMesh de cilindro unitário (raio 1, altura 1):
   * o vertex shader reescala as UVs pela escala de cada instância, mantendo a textura em metros.
   */
  instancedCylinder(key: string): THREE.Material {
    let m = this.instancedMats.get(key);
    if (m) return m;
    const base = this.get(key) as THREE.MeshStandardMaterial;
    const mat = base.clone();
    const tile = this.tile(key).toFixed(3);
    mat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader.replace(
        '#include <uv_vertex>',
        `#include <uv_vertex>
        #ifdef USE_INSTANCING
          vec2 instUvScale = vec2(length(instanceMatrix[0].xyz) * 6.2832, length(instanceMatrix[1].xyz)) / ${tile};
          #ifdef USE_MAP
            vMapUv *= instUvScale;
          #endif
          #ifdef USE_NORMALMAP
            vNormalMapUv *= instUvScale;
          #endif
          #ifdef USE_ROUGHNESSMAP
            vRoughnessMapUv *= instUvScale;
          #endif
          #ifdef USE_AOMAP
            vAoMapUv *= instUvScale;
          #endif
        #endif`,
      );
    };
    mat.customProgramCacheKey = () => `instancedCylinder:${tile}`;
    this.instancedMats.set(key, mat);
    m = mat;
    return m;
  }

  get(key: string): THREE.Material {
    const m = this.mats.get(key);
    if (!m) throw new Error(`Material desconhecido: ${key}`);
    return m;
  }

  wallpaperKey(t: number): string {
    return `wallpaper:${blendStep(t)}`;
  }

  carpetKey(t: number): string {
    return `carpet:${blendStep(t)}`;
  }

  private async init(renderer: THREE.WebGLRenderer): Promise<void> {
    const R: [number, number] = [1, 1];
    const defs: [string, string, Omit<PBROptions, 'repeat'>][] = [
      ['carpet', 'carpet', { ao: true, aoIntensity: 0.8 }],
      ['wallpaper', 'wallpaper', { normalScale: 0.8 }],
      ['ceilingTile', 'ceiling', { ao: true, normalScale: 0.6, tint: 0xe6dfc2 }],
      ['concreteFloor', 'concrete_floor', { ao: true, tint: 0x9a9c9e }],
      ['concreteWall', 'concrete_wall', { tint: 0x8e959b }],
      ['concreteCeiling', 'concrete_wall', { tint: 0x5c6166 }],
      ['paintedBrick', 'painted_brick', { ao: true, tint: 0xa9aeb2 }],
      ['rustMetal', 'rust_metal', { metalness: 0.55, tint: 0x9a9a9a }],
      ['darkMetal', 'rust_metal', { metalness: 0.6, tint: 0x4a4d50 }],
      ['paintedMetal', 'painted_metal', { ao: true, metalness: 0.3, tint: 0x8f969c }],
      ['paintYellow', 'painted_metal', { ao: true, metalness: 0.2, tint: 0x9c8a3a }],
      ['ductMetal', 'painted_metal', { ao: true, metalness: 0.5, tint: 0x6f767c }],
      ['wood', 'wood_planks', { ao: true, tint: 0xb39a80 }],
      ['cardboard', 'cardboard', { tint: 0xa89070 }],
      ['plastic', 'plastic', { tint: 0x5d6a74 }],
      // Level 2: concreto sujo e mofado, canos enferrujados, metal escuro e oleoso
      ['grimeConcrete', 'concrete_wall', { tint: 0x5a5a52 }],
      ['grimeFloor', 'concrete_floor', { ao: true, tint: 0x45423c }],
      ['grimeCeiling', 'concrete_wall', { tint: 0x34342f }],
      ['rustPipe', 'rust_metal', { metalness: 0.45, tint: 0xb0714a }],
      ['oilyMetal', 'rust_metal', { metalness: 0.75, tint: 0x3c3d3e }],
      ['valveRed', 'painted_metal', { ao: true, metalness: 0.3, tint: 0x8a2a1c }],
      // Level !: hospital abandonado
      ['linoleum', 'plastic', { tint: 0x8d8a7a }],
      ['hospitalWall', 'concrete_wall', { tint: 0xb9b3a3 }],
      ['hospitalTile', 'ceiling', { ao: true, tint: 0x5f8f88 }],
      ['hospitalDoor', 'painted_metal', { ao: true, metalness: 0.3, tint: 0x7f948a }],
      ['emergencyDoor', 'painted_metal', { ao: true, metalness: 0.35, tint: 0x7a1d16 }],
      ['mattress', 'plastic', { tint: 0x7b8d88 }],
      ['oxygen', 'painted_metal', { ao: true, metalness: 0.4, tint: 0x2f6a3c }],
    ];
    const loaded = await Promise.all(defs.map(([, folder, o]) => loadPBRMaterial(folder, { ...o, repeat: R })));
    defs.forEach(([key], i) => {
      const m = loaded[i];
      if (m) this.mats.set(key, m);
    });

    // Variantes de transição: papel de parede amarelo → cinza sujo, carpete → carpete encharcado
    const wall = this.get('wallpaper') as THREE.MeshStandardMaterial;
    const carpet = this.get('carpet') as THREE.MeshStandardMaterial;
    for (let i = 0; i < BLEND_STEPS; i++) {
      const k = i / (BLEND_STEPS - 1);
      const w = wall.clone();
      w.color.copy(YELLOW_WALL).lerp(DIRTY_GREY_WALL, k);
      this.mats.set(`wallpaper:${i}`, w);
      const c = carpet.clone();
      c.color.copy(CARPET_TINT).lerp(WET_CARPET_TINT, k);
      c.roughness = 1 - k * 0.35;
      this.mats.set(`carpet:${i}`, c);
    }

    this.mats.set('puddle', this.makePuddle(renderer));
    this.mats.set('stripeYellow', this.makeStripe(0xa89548));
    this.mats.set('stripeWhite', this.makeStripe(0xa6a8a4));
    this.mats.set('oil', this.makeOil());
    (this.get('oilyMetal') as THREE.MeshStandardMaterial).roughness = 0.55;
    this.mats.set('gaugeFace', new THREE.MeshStandardMaterial({ color: 0xd6d1bf, roughness: 0.35 }));
    // Linóleo gasto, mas liso: reflete o vermelho dos giroflex
    const lino = this.get('linoleum') as THREE.MeshStandardMaterial;
    lino.roughnessMap = null;
    lino.roughness = 0.32;
    this.mats.set('exitGreen', makeSignMaterial('#0f7a3a'));
    this.mats.set('exitRed', makeSignMaterial('#9a1010'));
    this.mats.set('exclaimMark', makeExclaimMaterial(false));
    this.mats.set('exclaimSign', makeExclaimMaterial(true));
    this.mats.set('curtain', makeCurtainMaterial());
    // Level 37: azulejos procedurais com cáusticas, porta branca de madeira
    for (const [key, mat, tile] of makePoolLibraryMaterials(this.get('wood') as THREE.MeshStandardMaterial)) {
      this.mats.set(key, mat);
      TILE[key] = tile;
    }
    // Level 94: maquete suburbana fosca
    for (const [key, mat, tile] of makeMotionLibraryMaterials()) {
      this.mats.set(key, mat);
      TILE[key] = tile;
    }
    // Level 188: pátio de concreto úmido, corredores de hotel; poças refletem as janelas acesas
    for (const [key, mat, tile] of makeCourtLibraryMaterials((k) => this.get(k) as THREE.MeshStandardMaterial)) {
      this.mats.set(key, mat);
      TILE[key] = tile;
    }
    this.mats.set('courtPuddle', this.makePuddle(renderer, makeCourtyardEnv(renderer), 0x0a1016));
  }

  /** Água parada: quase espelhada, turva/esverdeada, refletindo um "teto de fluorescentes" genérico. */
  private makePuddle(renderer: THREE.WebGLRenderer, env?: THREE.Texture, color = 0x0f1a16): THREE.Material {
    const concrete = this.get('concreteFloor') as THREE.MeshStandardMaterial;
    return new THREE.MeshPhysicalMaterial({
      color,
      roughness: 0.05,
      metalness: 0,
      transparent: true,
      opacity: 0.86,
      normalMap: concrete.normalMap,
      normalScale: new THREE.Vector2(0.06, 0.06),
      envMap: env ?? makeFluorescentEnv(renderer),
      envMapIntensity: 0.9,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      depthWrite: false,
    });
  }

  private makeStripe(color: number): THREE.Material {
    return new THREE.MeshStandardMaterial({
      color,
      roughness: 0.85,
      transparent: true,
      opacity: 0.5,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
  }

  private makeOil(): THREE.Material {
    const size = 128;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      for (let i = 0; i < 14; i++) {
        const x = size / 2 + (Math.random() - 0.5) * size * 0.4;
        const y = size / 2 + (Math.random() - 0.5) * size * 0.4;
        const r = size * (0.1 + Math.random() * 0.25);
        const g = ctx.createRadialGradient(x, y, 0, x, y, r);
        g.addColorStop(0, 'rgba(255,255,255,0.55)');
        g.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, size, size);
      }
    }
    const alphaMap = new THREE.CanvasTexture(canvas);
    return new THREE.MeshStandardMaterial({
      color: 0x050505,
      roughness: 0.25,
      alphaMap,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
  }
}

/** Placa luminosa SAÍDA / EXIT (sem iluminação real: emissiva + bloom). */
function makeSignMaterial(bg: string): THREE.Material {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 96;
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, 256, 96);
    ctx.strokeStyle = 'rgba(255,255,255,0.8)';
    ctx.lineWidth = 4;
    ctx.strokeRect(6, 6, 244, 84);
    ctx.fillStyle = '#f4f4ea';
    ctx.font = 'bold 44px Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('SAÍDA', 118, 40);
    ctx.font = 'bold 22px Arial, sans-serif';
    ctx.fillText('EXIT  ➜', 128, 74);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return new THREE.MeshBasicMaterial({ map: tex, color: new THREE.Color(2.4, 2.4, 2.4) });
}

/** "!" de tinta preta, escorrido e riscado (marca de passagem para o Level !). */
function makeExclaimMaterial(plate: boolean): THREE.Material {
  const w = 256;
  const h = 320;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  if (ctx) {
    if (plate) {
      ctx.fillStyle = '#d9cfa6';
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = '#2a2a2a';
      ctx.lineWidth = 10;
      ctx.strokeRect(5, 5, w - 10, h - 10);
    }
    ctx.strokeStyle = '#0b0b0b';
    ctx.fillStyle = '#0b0b0b';
    ctx.lineCap = 'round';
    // traço principal feito com várias pinceladas tremidas
    for (let k = 0; k < 7; k++) {
      ctx.lineWidth = 16 + Math.random() * 14;
      ctx.beginPath();
      ctx.moveTo(w / 2 + (Math.random() - 0.5) * 14, 30 + Math.random() * 10);
      ctx.lineTo(w / 2 + (Math.random() - 0.5) * 22, 195 + Math.random() * 15);
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.arc(w / 2 + (Math.random() - 0.5) * 8, 260, 22, 0, Math.PI * 2);
    ctx.fill();
    // escorridos de tinta
    for (let k = 0; k < 5; k++) {
      const x = w / 2 + (Math.random() - 0.5) * 40;
      ctx.lineWidth = 3 + Math.random() * 4;
      ctx.beginPath();
      ctx.moveTo(x, 150 + Math.random() * 60);
      ctx.lineTo(x + (Math.random() - 0.5) * 4, 230 + Math.random() * 80);
      ctx.stroke();
    }
    // riscado por cima, em diagonal
    ctx.lineWidth = 9;
    ctx.beginPath();
    ctx.moveTo(40, 80);
    ctx.lineTo(w - 40, 230);
    ctx.stroke();
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(w - 50, 60);
    ctx.lineTo(55, 250);
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return new THREE.MeshStandardMaterial({
    map: tex,
    transparent: !plate,
    alphaTest: plate ? 0 : 0.35,
    roughness: 0.85,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    side: THREE.DoubleSide,
  });
}

/** Cortina hospitalar verde-clara, rasgada (buracos no alfa). */
function makeCurtainMaterial(): THREE.Material {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 256;
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#a9c2b4';
    ctx.fillRect(0, 0, 128, 256);
    for (let x = 0; x < 128; x += 16) {
      ctx.fillStyle = 'rgba(40,60,50,0.25)';
      ctx.fillRect(x, 0, 5, 256);
    }
    ctx.globalCompositeOperation = 'destination-out';
    for (let k = 0; k < 9; k++) {
      ctx.beginPath();
      const x = Math.random() * 128;
      const y = 80 + Math.random() * 176;
      ctx.moveTo(x, y);
      ctx.lineTo(x + (Math.random() - 0.5) * 40, 256);
      ctx.lineTo(x + (Math.random() - 0.5) * 50, 256);
      ctx.closePath();
      ctx.fill();
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return new THREE.MeshStandardMaterial({ map: tex, alphaTest: 0.5, side: THREE.DoubleSide, roughness: 1 });
}

/** Env map pré-filtrado de um galpão escuro com fileiras de fluorescentes no teto (para as poças). */
function makeFluorescentEnv(renderer: THREE.WebGLRenderer): THREE.Texture {
  const scene = new THREE.Scene();
  const room = new THREE.Mesh(
    new THREE.BoxGeometry(40, 8, 40),
    new THREE.MeshBasicMaterial({ color: 0x0b0d10, side: THREE.BackSide }),
  );
  scene.add(room);
  const tubeMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(3.2, 3.5, 3.8) });
  const tubeGeo = new THREE.BoxGeometry(0.3, 0.05, 2);
  for (let x = -16; x <= 16; x += 8) {
    for (let z = -16; z <= 16; z += 6) {
      const tube = new THREE.Mesh(tubeGeo, tubeMat);
      tube.position.set(x, 3.9, z);
      scene.add(tube);
    }
  }
  const pmrem = new THREE.PMREMGenerator(renderer);
  const env = pmrem.fromScene(scene, 0.02).texture;
  pmrem.dispose();
  room.geometry.dispose();
  tubeGeo.dispose();
  return env;
}
