import type { Physics, Vec3 } from '@/physics/Physics';
import type { World } from '@/world/World';
import { HEIGHTS } from '@/world/ChunkGenerator';
import type { WorldLevel } from '@/core/config';

/** Altura dos olhos usada nas sondagens de espaço livre. */
const PROBE_EYE_Y = 1.6;
const PROBE_FEED_Y = 1.8;
const PROBE_MAX = 40;

export interface Spot {
  x: number;
  z: number;
  yaw: number;
}

export interface CameraSpot extends Spot {
  h: number;
  pitch: number;
}

const origin: Vec3 = { x: 0, y: 0, z: 0 };
const dir: Vec3 = { x: 0, y: 0, z: 0 };

function probe(physics: Physics, x: number, y: number, z: number, dx: number, dz: number, max: number): number {
  origin.x = x;
  origin.y = y;
  origin.z = z;
  dir.x = dx;
  dir.y = 0;
  dir.z = dz;
  return physics.castRay(origin, dir, max)?.distance ?? max;
}

/** Direção "para frente" de um yaw (o jogo olha para -Z com yaw 0). */
const forwardX = (yaw: number) => -Math.sin(yaw);
const forwardZ = (yaw: number) => -Math.cos(yaw);

/**
 * Ponto de nascimento no chunk inicial com a visão mais aberta (ninguém nasce encarando a parede).
 * Pontua cada célula livre pela soma das distâncias livres em 8 direções + a mais longa.
 */
export function findOpenSpawn(world: World, physics: Physics): Spot | null {
  const chunk = world.chunkAt(0, 0);
  if (!chunk) return null;
  physics.refreshQueries();
  let best: Spot | null = null;
  let bestScore = -1;
  for (const p of chunk.spawnPoints) {
    let total = 0;
    let longest = 0;
    let yaw = 0;
    for (let k = 0; k < 8; k++) {
      const a = (k * Math.PI) / 4;
      const d = probe(physics, p.x, PROBE_EYE_Y, p.z, forwardX(a), forwardZ(a), PROBE_MAX);
      total += Math.min(d, 12);
      if (d > longest) {
        longest = d;
        yaw = a;
      }
    }
    const score = total + longest * 0.5;
    if (score > bestScore) {
      bestScore = score;
      best = { x: p.x, z: p.z, yaw };
    }
  }
  return best;
}

/**
 * Câmera de segurança do menu: procura perto da origem um corredor longo, com paredes dos dois lados
 * ao longo do trecho à frente, e recua a câmera para trás no próprio corredor, perto do teto.
 */
export function findCorridorView(world: World, physics: Physics, level: WorldLevel): CameraSpot {
  physics.refreshQueries();
  let best: CameraSpot = { x: 0, z: 0, yaw: 0, h: 2.4, pitch: 0 };
  let bestScore = -1;
  for (const chunk of world.chunks.values()) {
    if (Math.abs(chunk.info.cx) > 1 || Math.abs(chunk.info.cz) > 1) continue;
    const ceiling = HEIGHTS[chunk.info.kind];
    const lensBelowCeiling = chunk.info.kind === 'L0' ? 0.3 : level === 2 ? 0.4 : 0.6;
    for (const p of chunk.spawnPoints) {
      for (let k = 0; k < 4; k++) {
        const a = (k * Math.PI) / 2;
        const fx = forwardX(a);
        const fz = forwardZ(a);
        const ahead = probe(physics, p.x, PROBE_FEED_Y, p.z, fx, fz, PROBE_MAX);
        if (ahead < 14) continue;
        const behind = probe(physics, p.x, PROBE_FEED_Y, p.z, -fx, -fz, 5);
        let walled = 0;
        for (let t = 0; t < Math.min(ahead, 22); t += 3) {
          const qx = p.x + fx * t;
          const qz = p.z + fz * t;
          const left = probe(physics, qx, PROBE_FEED_Y, qz, fz, -fx, 6);
          const right = probe(physics, qx, PROBE_FEED_Y, qz, -fz, fx, 6);
          if (left < 3 && right < 3) walled += 2;
          else if (left < 3 || right < 3) walled += 1;
        }
        const score = Math.min(ahead, 30) * 0.6 + walled * 2 + Math.min(behind, 3);
        if (score <= bestScore) continue;
        bestScore = score;
        const backOff = Math.max(0, Math.min(behind - 0.4, 3.2));
        const h = Math.min(ceiling - lensBelowCeiling, 3.1);
        best = { x: p.x - fx * backOff, z: p.z - fz * backOff, yaw: a, h, pitch: -Math.atan2(h - 0.9, 8) };
      }
    }
  }
  return best;
}
