import * as THREE from 'three';

/** Altura da superfície da água em todo o Level 37 (o piso dos salões fica em y = 0). */
export const WATER_Y = 0.42;

/**
 * Uniforms compartilhados por todos os materiais do Level 37 (mesmo objeto em todos os shaders):
 * o jogo só escreve aqui uma vez por quadro.
 */
export const POOL_UNIFORMS = {
  uPoolTime: { value: 0 },
  uWaterY: { value: WATER_Y },
  /** Força das cáusticas (0 fora do Level 37: os materiais de azulejo também aparecem nas entradas). */
  uCaustic: { value: 0 },
  uCausticColor: { value: new THREE.Color(0.55, 0.85, 0.9) },
};

/** Metros por repetição das texturas de azulejo (8×8 azulejos de 25 cm). */
export const POOL_TILE_M = 2;

/** Função de cáusticas (rede de Voronoi animada, duas camadas) usada no piso, nas paredes e no Watcher. */
const CAUSTIC_GLSL = /* glsl */ `
  vec2 poolHash2(vec2 p) {
    p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));
    return fract(sin(p) * 43758.5453);
  }
  float poolCell(vec2 uv, float t) {
    vec2 i = floor(uv), f = fract(uv);
    float f1 = 8.0, f2 = 8.0;
    for (int y = -1; y <= 1; y++) {
      for (int x = -1; x <= 1; x++) {
        vec2 g = vec2(float(x), float(y));
        vec2 o = poolHash2(i + g);
        o = 0.5 + 0.42 * sin(t + 6.2831 * o);
        float d = length(g + o - f);
        if (d < f1) { f2 = f1; f1 = d; } else if (d < f2) { f2 = d; }
      }
    }
    return 1.0 - smoothstep(0.0, 0.13, f2 - f1);
  }
  float poolCaustic(vec3 p, float t) {
    vec2 uv = p.xz + vec2(p.y * 0.55, -p.y * 0.4);
    uv += 0.12 * vec2(sin(uv.y * 1.7 + t * 0.6), cos(uv.x * 1.3 + t * 0.5));
    float a = poolCell(uv * 1.35, t * 0.9);
    float b = poolCell(uv * 2.1 + 3.7, -t * 0.75);
    return pow(a * 0.65 + b * 0.5, 1.6);
  }
`;

/**
 * Azulejo com cáusticas: injeta no MeshStandardMaterial um brilho emissivo animado
 * abaixo da linha d'água (e um reflexo mais fraco nas paredes logo acima dela).
 */
function addCaustics(mat: THREE.MeshStandardMaterial, cacheKey: string): void {
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uPoolTime = POOL_UNIFORMS.uPoolTime;
    shader.uniforms.uWaterY = POOL_UNIFORMS.uWaterY;
    shader.uniforms.uCaustic = POOL_UNIFORMS.uCaustic;
    shader.uniforms.uCausticColor = POOL_UNIFORMS.uCausticColor;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vPoolWorld;')
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        vec4 poolW = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          poolW = instanceMatrix * poolW;
        #endif
        vPoolWorld = (modelMatrix * poolW).xyz;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vPoolWorld;
        uniform float uPoolTime;
        uniform float uWaterY;
        uniform float uCaustic;
        uniform vec3 uCausticColor;
        ${CAUSTIC_GLSL}`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        if (uCaustic > 0.001) {
          float depth = uWaterY - vPoolWorld.y;
          float under = smoothstep(-0.03, 0.04, depth) * exp(-max(depth, 0.0) * 0.12);
          float above = (1.0 - smoothstep(-0.03, 0.04, depth)) * (1.0 - smoothstep(0.0, 2.4, -depth)) * 0.28;
          float c = poolCaustic(vPoolWorld, uPoolTime);
          totalEmissiveRadiance += uCausticColor * diffuseColor.rgb * c * (under * 0.9 + above) * uCaustic;
          // A água tinge de azul tudo que está submerso
          diffuseColor.rgb *= mix(vec3(1.0), vec3(0.62, 0.9, 0.95), smoothstep(0.0, 0.5, depth));
        }`,
      );
  };
  mat.customProgramCacheKey = () => `poolCaustic:${cacheKey}`;
}

/** Textura de azulejo 8×8 (cor, normal e rugosidade) desenhada em canvas, sem arquivos. */
function makeTileTextures(base: string, grout: string, variation: number, dirt: number, seed: number): { map: THREE.Texture; normal: THREE.Texture; rough: THREE.Texture } {
  const size = 512;
  const tiles = 8;
  const step = size / tiles;
  const groutW = 5;
  let s = seed;
  const rnd = () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647;
  };

  const color = document.createElement('canvas');
  color.width = color.height = size;
  const c = color.getContext('2d');
  const height = document.createElement('canvas');
  height.width = height.height = size;
  const hctx = height.getContext('2d');
  const rough = document.createElement('canvas');
  rough.width = rough.height = size;
  const r = rough.getContext('2d');
  if (!c || !hctx || !r) throw new Error('canvas 2D indisponível');

  c.fillStyle = grout;
  c.fillRect(0, 0, size, size);
  hctx.fillStyle = '#000';
  hctx.fillRect(0, 0, size, size);
  r.fillStyle = '#d0d0d0';
  r.fillRect(0, 0, size, size);
  for (let j = 0; j < tiles; j++) {
    for (let i = 0; i < tiles; i++) {
      const x = i * step + groutW / 2;
      const y = j * step + groutW / 2;
      const w = step - groutW;
      const k = 1 + (rnd() - 0.5) * variation;
      c.fillStyle = base;
      c.fillRect(x, y, w, w);
      c.fillStyle = k > 1 ? `rgba(255,255,255,${(k - 1) * 1.5})` : `rgba(0,0,0,${(1 - k) * 1.5})`;
      c.fillRect(x, y, w, w);
      // brilho de esmalte e borda chanfrada
      const g = c.createLinearGradient(x, y, x + w, y + w);
      g.addColorStop(0, 'rgba(255,255,255,0.10)');
      g.addColorStop(0.5, 'rgba(255,255,255,0)');
      g.addColorStop(1, 'rgba(0,0,0,0.06)');
      c.fillStyle = g;
      c.fillRect(x, y, w, w);
      const bevel = 4;
      hctx.fillStyle = '#909090';
      hctx.fillRect(x, y, w, w);
      hctx.fillStyle = '#ffffff';
      hctx.fillRect(x + bevel, y + bevel, w - bevel * 2, w - bevel * 2);
      r.fillStyle = `rgb(${30 + rnd() * 25},${30 + rnd() * 25},${30 + rnd() * 25})`;
      r.fillRect(x, y, w, w);
    }
  }
  // Manchas de calcário / sujeira (mais fortes na água estagnada)
  for (let k = 0; k < 40 * dirt; k++) {
    const x = rnd() * size;
    const y = rnd() * size;
    const rad = 10 + rnd() * 60;
    const g = c.createRadialGradient(x, y, 0, x, y, rad);
    g.addColorStop(0, `rgba(60,70,40,${0.12 * dirt})`);
    g.addColorStop(1, 'rgba(60,70,40,0)');
    c.fillStyle = g;
    c.fillRect(0, 0, size, size);
  }

  // Normal a partir da altura (diferenças finitas)
  const hd = hctx.getImageData(0, 0, size, size).data;
  const nimg = hctx.createImageData(size, size);
  const nd = nimg.data;
  const at = (x: number, y: number) => (hd[(((y + size) % size) * size + ((x + size) % size)) * 4] ?? 0) / 255;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (at(x - 1, y) - at(x + 1, y)) * 2.2;
      const dy = (at(x, y - 1) - at(x, y + 1)) * 2.2;
      const len = Math.hypot(dx, dy, 1);
      const o = (y * size + x) * 4;
      nd[o] = ((dx / len) * 0.5 + 0.5) * 255;
      nd[o + 1] = ((dy / len) * 0.5 + 0.5) * 255;
      nd[o + 2] = ((1 / len) * 0.5 + 0.5) * 255;
      nd[o + 3] = 255;
    }
  }
  const normalCanvas = document.createElement('canvas');
  normalCanvas.width = normalCanvas.height = size;
  normalCanvas.getContext('2d')?.putImageData(nimg, 0, 0);

  const wrap = (canvas: HTMLCanvasElement, srgb: boolean): THREE.Texture => {
    const t = new THREE.CanvasTexture(canvas);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 8;
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
  return { map: wrap(color, true), normal: wrap(normalCanvas, false), rough: wrap(rough, false) };
}

function tileMaterial(key: string, base: string, grout: string, variation: number, dirt: number, seed: number): THREE.MeshStandardMaterial {
  const t = makeTileTextures(base, grout, variation, dirt, seed);
  const m = new THREE.MeshStandardMaterial({
    map: t.map,
    normalMap: t.normal,
    normalScale: new THREE.Vector2(0.7, 0.7),
    roughnessMap: t.rough,
    roughness: 1,
    metalness: 0,
  });
  addCaustics(m, key);
  return m;
}

const fogUniforms = () => THREE.UniformsUtils.clone(THREE.UniformsLib.fog);

/**
 * Superfície da água: transparente e cristalina (ou turva/esverdeada na água estagnada),
 * com ondulação procedural, fresnel e brilho do céu das claraboias. Vista de baixo, espelha.
 */
export function makeWaterMaterial(murky: boolean): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      ...fogUniforms(),
      uPoolTime: POOL_UNIFORMS.uPoolTime,
      uShallow: { value: murky ? new THREE.Color(0.16, 0.22, 0.1) : new THREE.Color(0.35, 0.78, 0.82) },
      uSky: { value: murky ? new THREE.Color(0.45, 0.5, 0.38) : new THREE.Color(0.92, 0.98, 1.0) },
      uMurk: { value: murky ? 1 : 0 },
    },
    vertexShader: /* glsl */ `
      #include <fog_pars_vertex>
      varying vec3 vWorld;
      void main() {
        vec4 w = modelMatrix * vec4(position, 1.0);
        vWorld = w.xyz;
        vec4 mvPosition = viewMatrix * w;
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }`,
    fragmentShader: /* glsl */ `
      #include <fog_pars_fragment>
      uniform float uPoolTime;
      uniform vec3 uShallow;
      uniform vec3 uSky;
      uniform float uMurk;
      varying vec3 vWorld;
      float h(vec2 p) {
        return sin(p.x * 1.9 + uPoolTime * 0.9) * 0.5 + sin(p.y * 2.3 - uPoolTime * 0.7) * 0.5
          + sin((p.x + p.y) * 4.1 + uPoolTime * 1.6) * 0.25 + sin((p.x - p.y) * 6.3 - uPoolTime * 2.1) * 0.12;
      }
      void main() {
        vec2 p = vWorld.xz;
        float e = 0.05;
        vec3 n = normalize(vec3((h(p - vec2(e, 0.0)) - h(p + vec2(e, 0.0))) * 0.06, 1.0, (h(p - vec2(0.0, e)) - h(p + vec2(0.0, e))) * 0.06));
        vec3 v = normalize(cameraPosition - vWorld);
        bool below = cameraPosition.y < vWorld.y;
        if (below) n = -n;
        float cosv = clamp(dot(n, v), 0.0, 1.0);
        float fres = 0.02 + 0.98 * pow(1.0 - cosv, 5.0);
        vec3 r = reflect(-v, n);
        float sky = smoothstep(-0.1, 0.9, r.y);
        vec3 refl = mix(uShallow * 1.3, uSky, sky);
        // brilhos das claraboias dançando na superfície
        float glint = pow(max(0.0, sin(p.x * 7.0 + uPoolTime * 1.3) * sin(p.y * 6.0 - uPoolTime * 1.1)), 24.0) * (1.0 - uMurk) * 0.8;
        vec3 col = mix(uShallow, refl, fres) + glint;
        float a = mix(0.14, 0.78, fres);
        a = mix(a, 0.9, uMurk);
        if (below) {
          // reflexão interna total: de baixo, a superfície vira um espelho azulado
          col = mix(uShallow * 0.55, vec3(0.55, 0.88, 0.95), smoothstep(0.2, 0.9, cosv));
          a = mix(0.85, 0.35, cosv);
        }
        gl_FragColor = vec4(col, a);
        #include <fog_fragment>
      }`,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: true,
  });
}

/** Volume de luz solar entrando pela claraboia (cone aberto, aditivo, com estrias de poeira). */
export function makeGodRayMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uPoolTime: POOL_UNIFORMS.uPoolTime, uStrength: { value: 0.5 }, uColor: { value: new THREE.Color(1, 0.96, 0.86) } },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying float vEdge;
      varying float vWorldY;
      void main() {
        vUv = uv;
        vec4 w = modelMatrix * vec4(position, 1.0);
        vWorldY = w.y;
        vec4 mv = viewMatrix * w;
        vec3 n = normalize(normalMatrix * normal);
        vEdge = abs(dot(n, normalize(-mv.xyz)));
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uPoolTime;
      uniform float uStrength;
      uniform vec3 uColor;
      varying vec2 vUv;
      varying float vEdge;
      varying float vWorldY;
      float hash(float x) { return fract(sin(x * 91.7) * 43758.5453); }
      void main() {
        float a = vUv.x * 40.0;
        float streak = mix(hash(floor(a)), hash(floor(a) + 1.0), fract(a));
        streak = 0.55 + 0.45 * streak * (0.7 + 0.3 * sin(uPoolTime * 0.4 + vUv.x * 30.0));
        float along = smoothstep(0.0, 0.25, vUv.y) * (1.0 - smoothstep(0.85, 1.0, vUv.y));
        float soft = pow(vEdge, 1.6);
        float water = smoothstep(0.3, 1.2, vWorldY); // some ao tocar a água
        gl_FragColor = vec4(uColor * uStrength * streak * along * soft * water, 1.0);
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
}

/** Jato d'água / cortina de vapor e água: ruído rolando ao longo do comprimento (UV.y). */
export function makeGushMaterial(curtain: boolean): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      ...fogUniforms(),
      uPoolTime: POOL_UNIFORMS.uPoolTime,
      uColor: { value: curtain ? new THREE.Color(1.6, 1.8, 1.9) : new THREE.Color(0.75, 0.9, 1.0) },
      uSpeed: { value: curtain ? 0.35 : 2.6 },
      uAlpha: { value: curtain ? 0.5 : 0.7 },
    },
    vertexShader: /* glsl */ `
      #include <fog_pars_vertex>
      varying vec2 vUv;
      void main() {
        vUv = uv;
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }`,
    fragmentShader: /* glsl */ `
      #include <fog_pars_fragment>
      uniform float uPoolTime;
      uniform vec3 uColor;
      uniform float uSpeed;
      uniform float uAlpha;
      varying vec2 vUv;
      float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float noise(vec2 p) {
        vec2 i = floor(p), f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
      }
      void main() {
        vec2 p = vec2(vUv.x * 9.0, vUv.y * 3.0 + uPoolTime * uSpeed);
        float n = noise(p) * 0.6 + noise(p * 2.3 + 4.0) * 0.4;
        float edge = smoothstep(0.0, 0.15, vUv.x) * smoothstep(1.0, 0.85, vUv.x);
        float a = (0.35 + 0.65 * n) * edge * uAlpha;
        gl_FragColor = vec4(uColor * (0.7 + n * 0.5), a);
        #include <fog_fragment>
      }`,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: true,
  });
}

/**
 * O Watcher: silhueta branca translúcida, como feita de água/vapor.
 * Brilha nas bordas (fresnel), tremula de leve e some com `uFade`.
 */
export function makeWatcherMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { ...fogUniforms(), uPoolTime: POOL_UNIFORMS.uPoolTime, uFade: { value: 1 } },
    vertexShader: /* glsl */ `
      #include <fog_pars_vertex>
      uniform float uPoolTime;
      varying float vRim;
      varying float vY;
      void main() {
        vec3 p = position;
        p.x += sin(p.y * 9.0 + uPoolTime * 2.1) * 0.008;
        p.z += cos(p.y * 7.0 + uPoolTime * 1.7) * 0.008;
        vec4 w = modelMatrix * vec4(p, 1.0);
        vY = w.y;
        vec4 mvPosition = viewMatrix * w;
        vec3 n = normalize(normalMatrix * normal);
        vRim = 1.0 - abs(dot(n, normalize(-mvPosition.xyz)));
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }`,
    fragmentShader: /* glsl */ `
      #include <fog_pars_fragment>
      uniform float uPoolTime;
      uniform float uFade;
      varying float vRim;
      varying float vY;
      void main() {
        float shimmer = 0.85 + 0.15 * sin(vY * 30.0 - uPoolTime * 3.0);
        float a = (0.28 + 0.72 * pow(vRim, 1.4)) * shimmer * uFade;
        gl_FragColor = vec4(vec3(1.25, 1.35, 1.4), a * 0.85);
        #include <fog_fragment>
      }`,
    transparent: true,
    depthWrite: false,
    fog: true,
  });
}

/** Materiais de azulejo e porta registrados na MaterialLibrary (chave → material, metros por repetição). */
export function makePoolLibraryMaterials(wood: THREE.MeshStandardMaterial): [string, THREE.Material, number][] {
  // madeira pintada de branco: só o relevo dos veios aparece por baixo da tinta
  const door = wood.clone();
  door.map = null;
  door.aoMap = null;
  door.color.set(0xeeece4);
  door.roughnessMap = null;
  door.roughness = 0.6;
  return [
    ['poolTile', tileMaterial('white', '#eef3f3', '#b9c4c6', 0.05, 0.15, 11), POOL_TILE_M],
    ['poolTileBlue', tileMaterial('blue', '#6cc9d6', '#a9d8de', 0.08, 0.1, 23), POOL_TILE_M],
    ['poolTileDeep', tileMaterial('deep', '#2b8fb3', '#69aecb', 0.1, 0.1, 37), POOL_TILE_M],
    ['poolTileMurky', tileMaterial('murky', '#a3ab8c', '#6e7457', 0.18, 1.4, 41), POOL_TILE_M],
    ['poolWhiteDoor', door, 1.5],
    ['poolVoid', new THREE.MeshBasicMaterial({ color: 0x000000 }), 1],
    ['poolGlow', POOL_GLOW, 1],
    ['poolCurtain', CURTAIN, 1],
  ];
}

/** Materiais próprios do Level 37 (fora da biblioteca) para pré-compilar no carregamento. */
export const WATER_CLEAR = makeWaterMaterial(false);
export const WATER_MURKY = makeWaterMaterial(true);
export const GOD_RAY = makeGodRayMaterial();
export const GUSH = makeGushMaterial(false);
export const CURTAIN = makeGushMaterial(true);
export const SKYLIGHT = new THREE.MeshBasicMaterial({ color: 0xffffff });
/** Luz azul-piscina vazando pelas passagens para o Level 37 (emissiva, o bloom faz o resto). */
export const POOL_GLOW = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.5, 2.2, 2.6) });
export const POOL_LEVEL_MATERIALS: readonly THREE.Material[] = [WATER_CLEAR, WATER_MURKY, GOD_RAY, GUSH, CURTAIN, SKYLIGHT, POOL_GLOW];
