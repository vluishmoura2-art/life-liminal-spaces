import * as THREE from 'three';

/**
 * Materiais do Level 94 ("Motion"): tudo fosco e liso, como maquete de estúdio —
 * grama sintética aparada, asfalto perfeito, casas em tons pastel de plástico/papelão pintado.
 * As texturas são desenhadas em canvas (sem arquivos).
 */

function canvasTexture(size: number, draw: (c: CanvasRenderingContext2D, s: number) => void, srgb = true): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const c = canvas.getContext('2d');
  if (!c) throw new Error('canvas 2D indisponível');
  draw(c, size);
  const t = new THREE.CanvasTexture(canvas);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Ruído fino e uniforme por cima de uma cor (sem "sujeira": é tudo limpo demais). */
function speckle(c: CanvasRenderingContext2D, s: number, base: string, amount: number, alpha: number): void {
  c.fillStyle = base;
  c.fillRect(0, 0, s, s);
  for (let i = 0; i < s * s * amount; i++) {
    const v = Math.random() < 0.5 ? 255 : 0;
    c.fillStyle = `rgba(${v},${v},${v},${Math.random() * alpha})`;
    c.fillRect(Math.random() * s, Math.random() * s, 1 + Math.random(), 1 + Math.random());
  }
}

const matte = (color: THREE.ColorRepresentation, roughness = 0.92, map?: THREE.Texture): THREE.MeshStandardMaterial =>
  new THREE.MeshStandardMaterial({ color, roughness, metalness: 0, ...(map ? { map } : {}) });

/** Grama verde-limão aparada em faixas (como cortada com máquina), 4 m por repetição. */
function grassMaterial(): THREE.MeshStandardMaterial {
  const map = canvasTexture(256, (c, s) => {
    speckle(c, s, '#9ad84e', 0.35, 0.12);
    c.fillStyle = 'rgba(255,255,255,0.06)';
    c.fillRect(0, 0, s / 2, s);
  });
  return matte(0xffffff, 1, map);
}

function asphaltMaterial(): THREE.MeshStandardMaterial {
  const map = canvasTexture(256, (c, s) => speckle(c, s, '#55585d', 0.5, 0.1));
  return matte(0xffffff, 0.88, map);
}

/** Assoalho claro de tábuas envernizadas (piso das casas). */
function floorWoodMaterial(): THREE.MeshStandardMaterial {
  const map = canvasTexture(256, (c, s) => {
    speckle(c, s, '#c9a07a', 0.25, 0.08);
    c.fillStyle = 'rgba(90,55,30,0.35)';
    for (let y = 0; y < s; y += s / 8) c.fillRect(0, y, s, 2);
    for (let k = 0; k < 8; k++) c.fillRect(((k * 97) % s), k * (s / 8), 2, s / 8);
  });
  return matte(0xffffff, 0.7, map);
}

function sidewalkMaterial(): THREE.MeshStandardMaterial {
  const map = canvasTexture(256, (c, s) => {
    speckle(c, s, '#d4d0c6', 0.3, 0.08);
    c.strokeStyle = 'rgba(0,0,0,0.18)';
    c.lineWidth = 2;
    c.strokeRect(0, 0, s, s);
  });
  return matte(0xffffff, 0.95, map);
}

/** Desenho infantil de giz de cera (casa, céu azul, sol) atrás do papel de parede rasgado. */
function childPaintingMaterial(): THREE.MeshStandardMaterial {
  const w = 512;
  const map = canvasTexture(w, (c, s) => {
    // fora do rasgo fica transparente: aparece o papel de parede de verdade
    const cx = s / 2;
    const cy = s / 2 + 10;
    const hole: [number, number][] = [];
    for (let i = 0; i <= 40; i++) {
      const a = (i / 40) * Math.PI * 2;
      const r = s * (0.36 + Math.random() * 0.07);
      hole.push([cx + Math.cos(a) * r * 0.85, cy + Math.sin(a) * r]);
    }
    const path = () => {
      c.beginPath();
      hole.forEach(([x, y], i) => (i === 0 ? c.moveTo(x, y) : c.lineTo(x, y)));
      c.closePath();
    };
    c.save();
    path();
    c.clip();
    // céu e grama
    c.fillStyle = '#5bb8f5';
    c.fillRect(0, 0, s, s);
    c.fillStyle = '#7ed34a';
    c.fillRect(0, s * 0.64, s, s);
    const crayon = (color: string, width: number, pts: [number, number][]) => {
      c.strokeStyle = color;
      c.lineWidth = width;
      c.lineJoin = 'round';
      c.lineCap = 'round';
      for (let k = 0; k < 3; k++) {
        c.beginPath();
        pts.forEach(([x, y], i) => {
          const jx = x + (Math.random() - 0.5) * 5;
          const jy = y + (Math.random() - 0.5) * 5;
          if (i === 0) c.moveTo(jx, jy);
          else c.lineTo(jx, jy);
        });
        c.stroke();
      }
    };
    // casa
    c.fillStyle = '#f2a0b5';
    c.fillRect(s * 0.33, s * 0.44, s * 0.3, s * 0.24);
    crayon('#b03060', 5, [
      [s * 0.33, s * 0.68],
      [s * 0.33, s * 0.44],
      [s * 0.63, s * 0.44],
      [s * 0.63, s * 0.68],
    ]);
    crayon('#c0392b', 7, [
      [s * 0.3, s * 0.45],
      [s * 0.48, s * 0.3],
      [s * 0.66, s * 0.45],
    ]);
    c.fillStyle = '#7a4a2a';
    c.fillRect(s * 0.45, s * 0.55, s * 0.07, s * 0.13);
    c.fillStyle = '#ffffff';
    c.fillRect(s * 0.37, s * 0.49, s * 0.06, s * 0.05);
    c.fillRect(s * 0.54, s * 0.49, s * 0.06, s * 0.05);
    // sol com raios
    c.fillStyle = '#ffd61f';
    c.beginPath();
    c.arc(s * 0.76, s * 0.27, s * 0.06, 0, Math.PI * 2);
    c.fill();
    for (let k = 0; k < 9; k++) {
      const a = (k / 9) * Math.PI * 2;
      crayon('#ffb300', 4, [
        [s * 0.76 + Math.cos(a) * s * 0.08, s * 0.27 + Math.sin(a) * s * 0.08],
        [s * 0.76 + Math.cos(a) * s * 0.12, s * 0.27 + Math.sin(a) * s * 0.12],
      ]);
    }
    // bonequinho de palito, sorrindo demais
    crayon('#222', 3, [
      [s * 0.22, s * 0.6],
      [s * 0.22, s * 0.72],
    ]);
    c.strokeStyle = '#222';
    c.beginPath();
    c.arc(s * 0.22, s * 0.56, s * 0.035, 0, Math.PI * 2);
    c.stroke();
    c.beginPath();
    c.arc(s * 0.22, s * 0.56, s * 0.022, 0.1, Math.PI - 0.1);
    c.stroke();
    c.restore();
    // borda do papel rasgado: o verso branco e fibroso do papel de parede
    c.strokeStyle = 'rgba(244,236,205,1)';
    c.lineWidth = 9;
    path();
    c.stroke();
    c.strokeStyle = 'rgba(200,180,120,0.8)';
    c.lineWidth = 2;
    path();
    c.stroke();
  });
  return new THREE.MeshStandardMaterial({ map, roughness: 0.95, alphaTest: 0.5, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
}

/** Massinha de modelar: mosqueada, com marcas de dedo, fosca. */
function clayMap(base: string): THREE.CanvasTexture {
  return canvasTexture(256, (c, s) => {
    c.fillStyle = base;
    c.fillRect(0, 0, s, s);
    for (let i = 0; i < 70; i++) {
      const x = Math.random() * s;
      const y = Math.random() * s;
      const r = 6 + Math.random() * 22;
      const g = c.createRadialGradient(x, y, 0, x, y, r);
      const dark = Math.random() < 0.5;
      g.addColorStop(0, dark ? 'rgba(40,30,20,0.18)' : 'rgba(255,250,235,0.16)');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      c.fillStyle = g;
      c.fillRect(0, 0, s, s);
    }
    // digitais: arcos concêntricos finos
    c.strokeStyle = 'rgba(30,20,10,0.12)';
    c.lineWidth = 1;
    for (let k = 0; k < 6; k++) {
      const x = Math.random() * s;
      const y = Math.random() * s;
      for (let r = 3; r < 16; r += 2.5) {
        c.beginPath();
        c.arc(x, y, r, Math.random(), Math.random() + 2.4);
        c.stroke();
      }
    }
  });
}

/** Céu artificial: degradê liso de azul-celeste (dia) a preto sem estrelas (noite). Segue a câmera. */
export function makeSkyMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uTop: { value: new THREE.Color(0x2f8cff) }, uHorizon: { value: new THREE.Color(0xbfe3ff) } },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uTop;
      uniform vec3 uHorizon;
      varying vec3 vDir;
      void main() {
        float k = smoothstep(-0.05, 0.55, vDir.y);
        gl_FragColor = vec4(mix(uHorizon, uTop, k), 1.0);
      }`,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
  });
}

/**
 * Vidro fosco/cristalino do Castelo Transparente: brilha nas bordas (fresnel), quase invisível de frente.
 * Sem neblina: o castelo aparece de quase qualquer ponto do mapa.
 */
export function makeCastleGlassMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uNight: { value: 0 }, uTime: { value: 0 } },
    vertexShader: /* glsl */ `
      varying float vRim;
      varying float vY;
      void main() {
        vec4 w = modelMatrix * vec4(position, 1.0);
        vY = w.y;
        vec4 mv = viewMatrix * w;
        vec3 n = normalize(normalMatrix * normal);
        vRim = 1.0 - abs(dot(n, normalize(-mv.xyz)));
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uNight;
      uniform float uTime;
      varying float vRim;
      varying float vY;
      void main() {
        float shimmer = 0.9 + 0.1 * sin(vY * 0.8 - uTime * 0.6);
        float a = (0.1 + 0.6 * pow(vRim, 2.2)) * shimmer;
        vec3 day = vec3(0.86, 0.95, 1.0);
        vec3 night = vec3(0.55, 0.62, 0.85);
        gl_FragColor = vec4(mix(day, night, uNight) * (1.0 + pow(vRim, 4.0) * 0.6), a * mix(1.0, 0.75, uNight));
      }`,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: false,
  });
}

export const SKY = makeSkyMaterial();
export const CASTLE_GLASS = makeCastleGlassMaterial();
export const MOON = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.4, 2.4, 2.25), fog: false, transparent: true, depthWrite: false });
/** Luz do dia vazando por portas e pelo topo do poço da escada (emissiva). */
export const DAYLIGHT = new THREE.MeshBasicMaterial({ color: new THREE.Color(3, 3, 2.8) });
export const CLAY_GREY = new THREE.MeshStandardMaterial({ map: clayMap('#9a958b'), roughness: 0.95 });
export const CLAY_BEIGE = new THREE.MeshStandardMaterial({ map: clayMap('#c2ab8a'), roughness: 0.95 });
export const CLAY_DARK = new THREE.MeshStandardMaterial({ color: 0x090606, roughness: 0.7 });
export const TOY_RED = new THREE.MeshStandardMaterial({ map: clayMap('#a8453a'), roughness: 0.8 });
export const TOY_BLUE = new THREE.MeshStandardMaterial({ map: clayMap('#43579a'), roughness: 0.8 });
export const TOY_SILVER = new THREE.MeshStandardMaterial({ color: 0xa7aab0, roughness: 0.45, metalness: 0.5 });
export const MOTION_LEVEL_MATERIALS: readonly THREE.Material[] = [SKY, CASTLE_GLASS, MOON, DAYLIGHT, CLAY_GREY, CLAY_BEIGE, CLAY_DARK, TOY_RED, TOY_BLUE, TOY_SILVER];

/** Cores pastel das casas e dos telhados. */
export const HOUSE_KEYS = ['mHouse0', 'mHouse1', 'mHouse2', 'mHouse3', 'mHouse4', 'mHouse5'] as const;
export const ROOF_KEYS = ['mRoof0', 'mRoof1', 'mRoof2'] as const;

/** Materiais registrados na MaterialLibrary: [chave, material, metros por repetição]. */
export function makeMotionLibraryMaterials(): [string, THREE.Material, number][] {
  const pastel = [0xf4b6c2, 0xb6e3c9, 0xb3d4f2, 0xf6e3a1, 0xd2c1ef, 0xf7c9a6];
  const roofs = [0x9a5a6a, 0x5b7f9e, 0x8a6f4e];
  const out: [string, THREE.Material, number][] = [
    ['mGrass', grassMaterial(), 4],
    ['mAsphalt', asphaltMaterial(), 3],
    ['mSidewalk', sidewalkMaterial(), 2],
    ['mFloorWood', floorWoodMaterial(), 2],
    ['mTrim', matte(0xf6f3ea, 0.85), 1],
    ['mInterior', matte(0xefe7d8, 0.95), 1],
    ['mDark', matte(0x050506, 1), 1],
    ['mWindow', new THREE.MeshStandardMaterial({ color: 0x1b2833, roughness: 0.08, metalness: 0.3, transparent: true, opacity: 0.45, depthWrite: false }), 1],
    ['mWindowBlack', matte(0x020203, 0.3), 1],
    ['mLeaf', matte(0x63bf47, 1), 1],
    ['mTrunk', matte(0x8b5a36, 1), 1],
    ['mFabric', matte(0x8a9bb0, 1), 1],
    ['mFabric2', matte(0xc98f6a, 1), 1],
    ['mTowerWhite', matte(0xf1f1ec, 0.8), 2],
    ['mToyRed', matte(0xe0453a, 0.6), 1],
    ['mToyYellow', matte(0xf4c430, 0.6), 1],
    ['mToyBlue', matte(0x3a78d8, 0.6), 1],
    ['mSand', matte(0xe6d29a, 1), 1],
    ['mCastleFloor', new THREE.MeshStandardMaterial({ color: 0xd6ecf5, roughness: 0.25, metalness: 0.1 }), 2],
    ['mGreenDoor', matte(0x1f7a3a, 0.6), 1],
    ['mPainting', childPaintingMaterial(), 1],
    ['mDaylight', DAYLIGHT, 1],
  ];
  pastel.forEach((c, i) => out.push([`mHouse${i}`, matte(c, 0.95), 1]));
  roofs.forEach((c, i) => out.push([`mRoof${i}`, matte(c, 0.9), 1]));
  return out;
}
