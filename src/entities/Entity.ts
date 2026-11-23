import * as THREE from 'three';
import type { Physics } from '@/physics/Physics';
import type { PlayerController } from '@/player/PlayerController';
import type { Flashlight } from '@/player/Flashlight';
import type { LightSystem } from '@/world/LightSystem';
import type { AudioEngine } from '@/audio/AudioEngine';
import type { VHSEffect } from '@/render/VHSEffect';

export type EntityKind = 'faceling' | 'smiler' | 'hound' | 'skinstealer' | 'deathmoth';

/** Tudo que uma entidade pode consultar/afetar no mundo. */
export interface EntityContext {
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly player: PlayerController;
  readonly flashlight: Flashlight;
  readonly lights: LightSystem;
  readonly physics: Physics;
  readonly audio: AudioEngine;
  readonly vhs: VHSEffect;
  readonly elapsed: number;
  /** Causa dano ao jogador; `from` serve para empurrão/direção. */
  damage(amount: number, from: THREE.Vector3): void;
}

const tmp = new THREE.Vector3();
const tmp2 = new THREE.Vector3();
const frustum = new THREE.Frustum();
const projScreen = new THREE.Matrix4();

export abstract class Entity {
  abstract readonly kind: EntityKind;
  readonly group = new THREE.Group();
  alive = true;
  /** Tempo de vida restante; ao zerar, some assim que ninguém estiver olhando. */
  protected life: number;
  protected age = 0;

  constructor(position: THREE.Vector3, life: number) {
    this.group.position.copy(position);
    this.life = life;
  }

  abstract update(dt: number, ctx: EntityContext): void;

  dispose(scene: THREE.Scene): void {
    scene.remove(this.group);
    this.group.traverse((o) => {
      if (o instanceof THREE.Mesh || o instanceof THREE.Sprite) {
        o.geometry.dispose();
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) {
          (m as THREE.MeshStandardMaterial).map?.dispose();
          m.dispose();
        }
      }
    });
  }

  get position(): THREE.Vector3 {
    return this.group.position;
  }

  protected distanceToPlayer(ctx: EntityContext): number {
    return Math.hypot(this.position.x - ctx.player.position.x, this.position.z - ctx.player.position.z);
  }

  /** Ponto do corpo à altura `h` (para raycasts/visibilidade). */
  protected at(h: number, out = tmp): THREE.Vector3 {
    return out.set(this.position.x, this.position.y + h, this.position.z);
  }

  /** Está dentro do quadro da câmera e sem parede no meio? */
  protected isSeen(ctx: EntityContext, h = 1.2): boolean {
    const p = this.at(h, tmp2);
    projScreen.multiplyMatrices(ctx.camera.projectionMatrix, ctx.camera.matrixWorldInverse);
    frustum.setFromProjectionMatrix(projScreen);
    if (!frustum.containsPoint(p)) return false;
    return ctx.physics.lineOfSight(ctx.camera.position, p, 0.6);
  }

  /** Quão no centro da tela (0 = fora, 1 = mira). */
  protected gazeAmount(ctx: EntityContext, h = 1.2): number {
    const p = this.at(h, tmp2).sub(ctx.camera.position).normalize();
    const f = ctx.camera.getWorldDirection(tmp);
    return THREE.MathUtils.smoothstep(f.dot(p), 0.82, 0.99);
  }

  protected faceTowards(target: THREE.Vector3, dt: number, rate = 4): void {
    const want = Math.atan2(target.x - this.position.x, target.z - this.position.z);
    let d = want - this.group.rotation.y;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    this.group.rotation.y += d * Math.min(1, dt * rate);
  }

  /**
   * Anda em direção ao alvo desviando de obstáculos com raycasts curtos.
   * @returns falso se ficou bloqueado
   */
  protected moveTowards(target: THREE.Vector3, speed: number, dt: number, ctx: EntityContext, radius = 0.4): boolean {
    const dx = target.x - this.position.x;
    const dz = target.z - this.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 0.05) return true;
    const base = Math.atan2(dx, dz);
    const step = Math.min(dist, speed * dt);
    for (const off of [0, 0.5, -0.5, 1.0, -1.0, 1.5, -1.5]) {
      const a = base + off;
      const dir = { x: Math.sin(a), y: 0, z: Math.cos(a) };
      const hit = ctx.physics.castRay(this.at(0.5), dir, step + radius);
      if (!hit) {
        this.position.x += dir.x * step;
        this.position.z += dir.z * step;
        return true;
      }
    }
    return false;
  }
}
