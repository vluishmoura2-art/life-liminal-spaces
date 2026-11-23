import * as THREE from 'three';
import type { World } from '@/world/World';
import type { Entity, EntityContext, EntityKind } from './Entity';
import { Deathmoth, Faceling, Hound, SkinStealer, Smiler } from './Creatures';
import { mulberry32 } from '@/world/rng';

/** Configuração por nível: Level 2 tem encontros mais frequentes. */
const LEVEL_CFG = {
  1: { maxAlive: 3, chance: 0.11, roll: 7 },
  2: { maxAlive: 4, chance: 0.2, roll: 5 },
} as const;
const frustum = new THREE.Frustum();
const projScreen = new THREE.Matrix4();

interface SpawnRule {
  min: number;
  max: number;
  /** Iluminação máxima no ponto. */
  maxLight: number;
  /** Iluminação mínima (mariposas ficam perto das lâmpadas). */
  minLight?: number;
  /** Pode nascer dentro do quadro? (só bem longe) */
  inView: boolean;
}

const RULES: Record<EntityKind, SpawnRule> = {
  faceling: { min: 12, max: 28, maxLight: 0.4, inView: true },
  smiler: { min: 8, max: 20, maxLight: 0.08, inView: false },
  hound: { min: 14, max: 26, maxLight: 0.6, inView: false },
  skinstealer: { min: 16, max: 30, maxLight: 0.8, inView: false },
  deathmoth: { min: 8, max: 22, maxLight: 99, minLight: 0.15, inView: false },
};

/**
 * Decide quando e onde as entidades aparecem: raramente, de preferência no escuro
 * e muito mais durante apagões. No máximo uma de cada tipo, três ao mesmo tempo.
 */
export class Director {
  readonly entities: Entity[] = [];
  active = false;
  /** Segundos de calmaria depois de entrar no Level 1. */
  grace = 40;
  private nextRoll = 6;
  private readonly rand = mulberry32(Date.now() & 0xffff);

  constructor(private readonly world: World) {}

  /** Nível atual (1 ou 2) — muda frequência, limite e tipos. */
  level: 1 | 2 = 1;

  update(dt: number, ctx: EntityContext, blackout: number): void {
    for (const e of this.entities) e.update(dt, ctx);
    for (let i = this.entities.length - 1; i >= 0; i--) {
      const e = this.entities[i];
      if (!e) continue;
      const far = e.position.distanceTo(ctx.player.position) > 55;
      if (!e.alive || far) {
        e.dispose(ctx.scene);
        this.entities.splice(i, 1);
      }
    }
    if (!this.active) return;
    this.grace -= dt;
    if (this.grace > 0) return;
    this.nextRoll -= dt;
    if (this.nextRoll > 0) return;
    const cfg = LEVEL_CFG[this.level];
    this.nextRoll = cfg.roll;
    if (this.entities.length >= cfg.maxAlive) return;

    const playerDark = ctx.lights.illuminance(ctx.player.position) < 0.15;
    const chance = cfg.chance * (blackout > 0.5 ? 3 : 1) * (playerDark ? 1.5 : 1);
    if (this.rand() > chance) return;

    const weights: [EntityKind, number][] =
      this.level === 2
        ? blackout > 0.5
          ? [['smiler', 0.35], ['hound', 0.25], ['skinstealer', 0.15], ['faceling', 0.1], ['deathmoth', 0.15]]
          : [['faceling', 0.22], ['deathmoth', 0.26], ['hound', 0.2], ['smiler', 0.18], ['skinstealer', 0.14]]
        : blackout > 0.5
          ? [['smiler', 0.4], ['hound', 0.3], ['faceling', 0.15], ['skinstealer', 0.15]]
          : [['faceling', 0.4], ['skinstealer', 0.25], ['hound', 0.25], ['smiler', 0.1]];
    let r = this.rand() * weights.reduce((s, w) => s + w[1], 0);
    for (const [kind, w] of weights) {
      r -= w;
      if (r <= 0) {
        this.spawn(kind, ctx);
        break;
      }
    }
  }

  /** Força uma entidade (debug). Retorna falso se não achou lugar. */
  spawn(kind: EntityKind, ctx: EntityContext): boolean {
    if (this.entities.some((e) => e.kind === kind)) return false;
    // No Level 2 os Facelings surgem logo atrás das curvas
    const rule = kind === 'faceling' && this.level === 2 ? { ...RULES.faceling, min: 6, max: 14, inView: false } : RULES[kind];
    const p = this.findSpot(rule, ctx);
    if (!p) return false;
    const e =
      kind === 'faceling'
        ? new Faceling(p, this.rand, this.level === 2 && this.rand() < 0.4)
        : kind === 'smiler'
          ? new Smiler(p, ctx)
          : kind === 'hound'
            ? new Hound(p, ctx)
            : kind === 'deathmoth'
              ? new Deathmoth(p, ctx, this.rand() < 0.45)
              : new SkinStealer(p, ctx);
    e.group.rotation.y = Math.atan2(ctx.player.position.x - p.x, ctx.player.position.z - p.z);
    ctx.scene.add(e.group);
    this.entities.push(e);
    return true;
  }

  private findSpot(rule: SpawnRule, ctx: EntityContext): THREE.Vector3 | null {
    const pp = ctx.player.position;
    const candidates: THREE.Vector3[] = [];
    for (const s of this.world.spawnPoints()) {
      const d = Math.hypot(s.x - pp.x, s.z - pp.z);
      if (d >= rule.min && d <= rule.max) candidates.push(s);
    }
    projScreen.multiplyMatrices(ctx.camera.projectionMatrix, ctx.camera.matrixWorldInverse);
    frustum.setFromProjectionMatrix(projScreen);
    const probe = new THREE.Vector3();
    for (let tries = 0; tries < 40 && candidates.length; tries++) {
      const i = Math.floor(this.rand() * candidates.length);
      const c = candidates[i];
      if (!c) continue;
      candidates.splice(i, 1);
      probe.set(c.x, 1.4, c.z);
      const light = ctx.lights.illuminance(probe);
      if (light > rule.maxLight || light < (rule.minLight ?? 0)) continue;
      const visible = frustum.containsPoint(probe) && ctx.physics.lineOfSight(ctx.camera.position, probe, 0.6);
      if (visible && (!rule.inView || Math.hypot(c.x - pp.x, c.z - pp.z) < 20)) continue;
      return new THREE.Vector3(c.x, 0, c.z);
    }
    return null;
  }

  clear(scene: THREE.Scene): void {
    for (const e of this.entities) e.dispose(scene);
    this.entities.length = 0;
  }
}
