import * as THREE from 'three';
import type { Physics } from '@/physics/Physics';
import type { MaterialLibrary } from './materials';
import type { LightSystem } from './LightSystem';
import { CHUNK, buildChunk, chunkBuildSteps, isL2, makeChunkInfo, type Chunk, type ChunkInfo, type Crate, type GenContext, type Portal, type Vent } from './ChunkGenerator';

/** Piso sob os pés (som dos passos). 'tile'/'wade'/'swim' são do Level 37. */
export type Surface = 'carpet' | 'concrete' | 'wet' | 'metal' | 'tile' | 'wade' | 'swim' | 'grass' | 'asphalt' | 'wood';

/** Raio padrão (em chunks de 32 m) carregado em volta do jogador. */
export const DEFAULT_LOAD_RADIUS = 2;
/** Chunks além disso (distância de Chebyshev) são descarregados — histerese evita carregar/descarregar na borda. */
const UNLOAD_MARGIN = 1;
/** Quantas zonas "memorizadas" de chunks fora da tela manter antes de limpar. */
const MAX_REMEMBERED_INFOS = 400;
/** Tempo máximo por quadro gasto gerando chunks em segundo plano (ms). */
const BUILD_BUDGET_MS = 3;
/** Chunks a essa distância² (em chunks) ou menos são gerados na hora, se faltarem (emergência). */
const URGENT_DIST2 = 1;

const byDistance = (a: [number, number, number], b: [number, number, number]) => a[2] - b[2];

/** Chave numérica do chunk (sem criar strings por quadro). Válida para |cx|,|cz| < 32768. */
const key = (cx: number, cz: number): number => (cx + 32768) * 65536 + (cz + 32768);

/**
 * Mundo procedural infinito em chunks de 32×32 m.
 * Cada chunk tem um "t" de zona (0 = Level 0, 1 = Level 1) fixado na primeira vez em que é visto;
 * mudar `newChunkT` faz o mundo se transformar gradualmente à medida que o jogador avança.
 */
export class World {
  readonly chunks = new Map<number, Chunk>();
  readonly crateByCollider = new Map<number, Crate>();
  readonly portalByCollider = new Map<number, Portal>();
  /** Mundo desligado (jogador está no Level !, que é um corredor à parte). */
  suspended = false;
  readonly fogMaterial: THREE.ShaderMaterial;
  readonly steamMaterial: THREE.ShaderMaterial;
  /** Zona usada para chunks gerados a partir de agora. */
  newChunkT = 0;
  /** Raio de streaming (chunks). Diminui quando a visibilidade é curta (vapor/túneis do Level 2). */
  loadRadius = DEFAULT_LOAD_RADIUS;

  private readonly infos = new Map<number, ChunkInfo>();
  private readonly wanted: [number, number, number][] = [];
  /** Chunk sendo gerado aos poucos (fatias de BUILD_BUDGET_MS por quadro). */
  private pending: { k: number; cx: number; cz: number; steps: Generator<void, Chunk, void> } | null = null;
  private readonly opened = new Set<string>();
  private readonly ctx: GenContext;

  constructor(
    private readonly scene: THREE.Scene,
    private readonly physics: Physics,
    private readonly lights: LightSystem,
    readonly materials: MaterialLibrary,
  ) {
    this.fogMaterial = makeGroundFogMaterial();
    this.steamMaterial = makeSteamMaterial();
    const steamGeo = new THREE.CylinderGeometry(0.5, 0.03, 1.7, 14, 6, true);
    steamGeo.translate(0, 0.85, 0);
    steamGeo.rotateX(-Math.PI / 2);
    this.ctx = {
      physics,
      lights,
      materials,
      infoAt: (cx, cz) => this.infoAt(cx, cz),
      isCrateOpened: (id) => this.opened.has(id),
      fogMaterial: this.fogMaterial,
      tubeGeometry: new THREE.BoxGeometry(0.22, 0.05, 1.3),
      panelGeometry: new THREE.BoxGeometry(0.6, 0.03, 1.2),
      bulbGeometry: new THREE.SphereGeometry(0.07, 10, 8),
      fixtureMaterial: new THREE.MeshBasicMaterial({ color: 0xffffff }),
      steamGeometry: steamGeo,
      // 6 lados e sem tampas (as pontas ficam dentro das paredes): 12 triângulos por cano em vez de 32
      pipeGeometry: new THREE.CylinderGeometry(1, 1, 1, 6, 1, true),
      steamMaterial: this.steamMaterial,
    };
  }

  /** Materiais próprios do mundo (neblina, vapor, luminárias) para pré-compilar shaders. */
  warmupMaterials(): THREE.Material[] {
    return [this.fogMaterial, this.steamMaterial, this.ctx.fixtureMaterial];
  }

  chunkAt(cx: number, cz: number): Chunk | undefined {
    return this.chunks.get(key(cx, cz));
  }

  /** Ponto de nascimento seguro (centro de célula livre no chunk 0,0). */
  spawnPoint(): THREE.Vector3 {
    const info = this.infoAt(0, 0);
    if (info.kind === 'L0') return new THREE.Vector3(2, 1, 2);
    return isL2(info.kind) ? new THREE.Vector3(10, 1, 10) : new THREE.Vector3(8, 1, 12);
  }

  infoAt(cx: number, cz: number): ChunkInfo {
    const k = key(cx, cz);
    let info = this.infos.get(k);
    if (!info) {
      info = makeChunkInfo(cx, cz, this.newChunkT, this.materials);
      // Começando direto no Level 1, o chunk inicial é sempre um salão aberto
      if (cx === 0 && cz === 0 && info.kind !== 'L0') {
        info = this.newChunkT >= 2 ? { ...info, kind: 'TUNNELS', fog: false, heat: 0.2, wallKey: 'grimeConcrete' } : { ...info, kind: 'HALL', fog: false };
      }
      this.infos.set(k, info);
    }
    return info;
  }

  infoAtWorld(x: number, z: number): ChunkInfo {
    return this.infoAt(Math.floor(x / CHUNK), Math.floor(z / CHUNK));
  }

  /** Carrega chunks próximos (no máximo `budget` por chamada, para não travar) e descarrega os distantes. */
  update(pos: THREE.Vector3, budget = 1): void {
    if (this.suspended) return;
    const pcx = Math.floor(pos.x / CHUNK);
    const pcz = Math.floor(pos.z / CHUNK);
    const R = this.loadRadius;
    const reach = Math.ceil(R);
    const wanted = this.wanted;
    wanted.length = 0;
    for (let dz = -reach; dz <= reach; dz++) {
      for (let dx = -reach; dx <= reach; dx++) {
        if (dx * dx + dz * dz > (R + 0.5) ** 2) continue;
        const cx = pcx + dx;
        const cz = pcz + dz;
        if (!this.chunks.has(key(cx, cz))) wanted.push([cx, cz, dx * dx + dz * dz]);
      }
    }
    wanted.sort(byDistance);
    if (budget === Infinity) {
      this.finishPending();
      for (const w of wanted) if (!this.chunks.has(key(w[0], w[1]))) this.load(w[0], w[1]);
    } else {
      this.streamChunks(wanted);
    }

    for (const [k, chunk] of this.chunks) {
      const d = Math.max(Math.abs(chunk.info.cx - pcx), Math.abs(chunk.info.cz - pcz));
      if (d > Math.ceil(R) + UNLOAD_MARGIN) this.unload(k, chunk);
    }
    // Esquece zonas de chunks bem longe (o labirinto não é euclidiano: voltar não leva ao mesmo lugar)
    if (this.infos.size > MAX_REMEMBERED_INFOS) {
      for (const [k, info] of this.infos) {
        if (this.chunks.has(k)) continue;
        if (Math.max(Math.abs(info.cx - pcx), Math.abs(info.cz - pcz)) > Math.ceil(R) + UNLOAD_MARGIN + 2) this.infos.delete(k);
      }
    }
  }

  /** Descarta o mundo inteiro e gera de novo em volta de `center` com a zona `t` (troca de nível pelo menu). */
  reset(t: number, center: THREE.Vector3): void {
    this.suspend();
    this.suspended = false;
    this.newChunkT = t;
    this.update(center, Infinity);
  }

  /** Descarrega tudo e para de gerar chunks (entrada no Level !). */
  suspend(): void {
    this.finishPending();
    for (const [k, c] of [...this.chunks]) this.unload(k, c);
    this.infos.clear();
    this.opened.clear();
    this.suspended = true;
  }


  /** Descarta a zona memorizada de todos os chunks fora da tela (usado ao entrar de vez no Level 1). */
  forgetUnloaded(): void {
    for (const k of [...this.infos.keys()]) if (!this.chunks.has(k)) this.infos.delete(k);
  }

  minLoadedT(): number {
    let m = Infinity;
    for (const c of this.chunks.values()) m = Math.min(m, c.info.t);
    return m === Infinity ? 0 : m;
  }

  surfaceAt(x: number, z: number): Surface {
    const chunk = this.chunks.get(key(Math.floor(x / CHUNK), Math.floor(z / CHUNK)));
    if (!chunk) return 'concrete';
    for (const g of chunk.grates) if (x > g.x0 && x < g.x1 && z > g.z0 && z < g.z1) return 'metal';
    for (const p of chunk.puddles) if ((p.x - x) ** 2 + (p.z - z) ** 2 < p.r * p.r) return 'wet';
    return chunk.info.kind === 'L0' && chunk.info.t < 0.45 ? 'carpet' : 'concrete';
  }

  /** Saídas de vapor num raio (para som e calor). */
  ventsNear(pos: THREE.Vector3, radius: number, out: Vent[] = []): Vent[] {
    out.length = 0;
    const r2 = radius * radius;
    for (const c of this.chunks.values()) for (const v of c.vents) if (v.pos.distanceToSquared(pos) < r2) out.push(v);
    return out;
  }

  /** Caldeiras num raio (preenche `out`, sem alocar). */
  machinesNear(pos: THREE.Vector3, radius: number, out: THREE.Object3D[]): THREE.Object3D[] {
    out.length = 0;
    for (const c of this.chunks.values()) for (const m of c.machines) if (m.position.distanceTo(pos) < radius) out.push(m);
    return out;
  }

  *spawnPoints(): Generator<THREE.Vector3> {
    for (const c of this.chunks.values()) yield* c.spawnPoints;
  }

  markOpened(crate: Crate): void {
    this.opened.add(crate.id);
  }

  /**
   * Geração em segundo plano: avança o chunk pendente até estourar o orçamento do quadro;
   * só gera "na hora" o que estiver colado no jogador (teleporte, nascimento).
   */
  private streamChunks(wanted: readonly [number, number, number][]): void {
    for (const w of wanted) {
      if (w[2] > URGENT_DIST2) break;
      const k = key(w[0], w[1]);
      if (this.pending?.k === k) this.finishPending();
      else if (!this.chunks.has(k)) this.load(w[0], w[1]);
    }
    const start = performance.now();
    while (performance.now() - start < BUILD_BUDGET_MS) {
      if (!this.pending) {
        let next: [number, number, number] | undefined;
        for (const w of wanted) {
          if (!this.chunks.has(key(w[0], w[1]))) {
            next = w;
            break;
          }
        }
        if (!next) return;
        this.pending = { k: key(next[0], next[1]), cx: next[0], cz: next[1], steps: chunkBuildSteps(this.infoAt(next[0], next[1]), this.ctx) };
      }
      const r = this.pending.steps.next();
      if (r.done) {
        this.register(this.pending.k, r.value);
        this.pending = null;
      }
    }
  }

  private finishPending(): void {
    const p = this.pending;
    if (!p) return;
    this.pending = null;
    let r = p.steps.next();
    while (!r.done) r = p.steps.next();
    this.register(p.k, r.value);
  }

  private load(cx: number, cz: number): void {
    this.register(key(cx, cz), buildChunk(this.infoAt(cx, cz), this.ctx));
  }

  private register(k: number, chunk: Chunk): void {
    this.chunks.set(k, chunk);
    this.scene.add(chunk.group);
    for (const c of chunk.crates) this.crateByCollider.set(c.collider.handle, c);
    for (const p of chunk.portals) this.portalByCollider.set(p.collider.handle, p);
  }

  private unload(k: number, chunk: Chunk): void {
    this.scene.remove(chunk.group);
    // Geometrias de luminária são compartilhadas entre chunks; o resto é do chunk
    const shared = new Set([this.ctx.tubeGeometry, this.ctx.panelGeometry, this.ctx.bulbGeometry, this.ctx.steamGeometry, this.ctx.pipeGeometry]);
    chunk.group.traverse((o) => {
      if (o instanceof THREE.Mesh && !shared.has(o.geometry)) o.geometry.dispose();
    });
    this.physics.removeColliders(chunk.colliders);
    this.lights.remove(chunk.fixtures);
    for (const c of chunk.crates) this.crateByCollider.delete(c.collider.handle);
    for (const p of chunk.portals) this.portalByCollider.delete(p.collider.handle);
    this.chunks.delete(k);
  }
}

/** Jato de vapor: cone aberto com ruído rolando ao longo do comprimento, pulsando. */
function makeSteamMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uLight: { value: 0.6 } },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying float vPhase;
      varying vec3 vN;
      varying vec3 vV;
      void main() {
        vUv = uv;
        vPhase = dot(modelMatrix[3].xyz, vec3(3.1, 1.7, 2.3));
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vV = normalize(-mv.xyz);
        vN = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uLight;
      varying vec2 vUv;
      varying float vPhase;
      varying vec3 vN;
      varying vec3 vV;
      float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float noise(vec2 p) {
        vec2 i = floor(p), f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
      }
      void main() {
        float along = vUv.y;
        float n = noise(vec2(vUv.x * 7.0, along * 4.0 - uTime * 3.2 + vPhase));
        n = n * 0.6 + noise(vec2(vUv.x * 15.0, along * 9.0 - uTime * 5.0)) * 0.4;
        float edge = pow(abs(dot(vN, vV)), 1.2);
        float pulse = 0.55 + 0.45 * sin(uTime * 1.3 + vPhase) * sin(uTime * 0.37 + vPhase * 0.5);
        float a = pow(1.0 - along, 1.2) * smoothstep(0.0, 0.08, along) * n * edge * pulse * 0.55;
        gl_FragColor = vec4(vec3(0.82, 0.82, 0.78) * uLight, a);
      }`,
    transparent: true,
    depthWrite: false,
    // só a face de fora: o cone visto de dentro é raro e dobrava o overdraw
    side: THREE.FrontSide,
  });
}

/** Neblina rasteira: planos empilhados com ruído fbm em coordenadas de mundo (contínuo entre chunks). */
function makeGroundFogMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uColor: { value: new THREE.Color(0.55, 0.6, 0.66) },
      uLight: { value: 1 },
      uCam: { value: new THREE.Vector3() },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorld;
      void main() {
        vec4 w = modelMatrix * vec4(position, 1.0);
        vWorld = w.xyz;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uColor;
      uniform float uLight;
      uniform vec3 uCam;
      varying vec3 vWorld;
      float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float noise(vec2 p) {
        vec2 i = floor(p), f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
      }
      float fbm(vec2 p) {
        float v = 0.0, a = 0.5;
        for (int i = 0; i < 4; i++) { v += a * noise(p); p *= 2.03; a *= 0.5; }
        return v;
      }
      void main() {
        vec2 p = vWorld.xz * 0.11 + vec2(uTime * 0.035, uTime * 0.018) + vWorld.y * 3.7;
        float f = smoothstep(0.32, 0.85, fbm(p));
        float d = distance(vWorld.xz, uCam.xz);
        float fade = smoothstep(0.8, 4.0, d) * (1.0 - smoothstep(26.0, 44.0, d));
        float low = 1.0 - smoothstep(0.0, 1.5, vWorld.y);
        gl_FragColor = vec4(uColor * uLight, f * 0.3 * fade * (0.35 + low));
      }`,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
}
