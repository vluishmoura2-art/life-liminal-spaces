import * as THREE from 'three';
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';

const BASE = `${import.meta.env.BASE_URL}assets/textures/`;
let ktx2: KTX2Loader | null = null;

/**
 * Prepara o KTX2Loader (transcoder Basis em public/basis/, copiado no postinstall).
 * Precisa do renderer para detectar quais formatos comprimidos a GPU suporta.
 * Chame uma vez antes de carregar qualquer level.
 */
export function initTextureLoader(renderer: THREE.WebGLRenderer): void {
  ktx2 = new KTX2Loader().setTranscoderPath(`${import.meta.env.BASE_URL}basis/`).detectSupport(renderer);
}


/** Mesma textura usada por vários materiais (ex.: concreto em parede e teto) é transcodificada uma vez só. */
const cache = new Map<string, Promise<THREE.Texture>>();
function loadCached(loader: KTX2Loader, url: string): Promise<THREE.Texture> {
  let p = cache.get(url);
  if (!p) {
    p = loader.loadAsync(url);
    cache.set(url, p);
  }
  return p;
}

export interface PBROptions {
  /** Quantas repetições da textura no eixo U/V da geometria. */
  repeat: [number, number];
  /** Multiplica o albedo (útil para tingir texturas neutras). */
  tint?: THREE.ColorRepresentation;
  /** Se a pasta tem ao.ktx2. */
  ao?: boolean;
  aoIntensity?: number;
  normalScale?: number;
  anisotropy?: number;
  metalness?: number;
}

/**
 * Carrega um conjunto PBR de `public/assets/textures/<name>/`
 * (color, normal [OpenGL], roughness, ao opcional — todos .ktx2, gerados por `npm run textures`).
 */
export async function loadPBRMaterial(name: string, opts: PBROptions): Promise<THREE.MeshStandardMaterial> {
  const loader = ktx2;
  if (!loader) throw new Error('initTextureLoader(renderer) não foi chamado');

  const files = ['color', 'normal', 'roughness', ...(opts.ao ? ['ao'] : [])];
  const [map, normalMap, roughnessMap, aoMap] = await Promise.all(
    files.map((f) => loadCached(loader, `${BASE}${name}/${f}.ktx2`)),
  );
  if (!map || !normalMap || !roughnessMap) throw new Error(`Texturas PBR incompletas: ${name}`);

  for (const tex of [map, normalMap, roughnessMap, aoMap]) {
    if (!tex) continue;
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(opts.repeat[0], opts.repeat[1]);
    tex.anisotropy = opts.anisotropy ?? 8;
  }
  // Só o albedo é sRGB; os demais são dados lineares
  map.colorSpace = THREE.SRGBColorSpace;
  for (const tex of [normalMap, roughnessMap, aoMap]) if (tex) tex.colorSpace = THREE.NoColorSpace;

  const ns = opts.normalScale ?? 1;
  return new THREE.MeshStandardMaterial({
    map,
    normalMap,
    normalScale: new THREE.Vector2(ns, ns),
    roughnessMap,
    roughness: 1,
    metalness: opts.metalness ?? 0,
    color: opts.tint ?? 0xffffff,
    ...(aoMap ? { aoMap, aoMapIntensity: opts.aoIntensity ?? 1 } : {}),
  });
}

