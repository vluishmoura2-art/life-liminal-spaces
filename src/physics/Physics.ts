import RAPIER from '@dimforge/rapier3d-compat';

export type Rapier = typeof RAPIER;

/** Passo fixo de física (60 Hz), desacoplado do framerate de render. */
export const PHYSICS_DT = 1 / 60;

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/**
 * Resultado de raycast. ATENÇÃO: o objeto é reutilizado entre chamadas (zero alocação por quadro);
 * copie os campos se precisar guardá-los.
 */
export interface RayHit {
  distance: number;
  collider: RAPIER.Collider;
}

export class Physics {
  readonly world: RAPIER.World;
  private accumulator = 0;
  /** Corpo ignorado pelos raycasts (o jogador). */
  excludeBody: RAPIER.RigidBody | undefined;
  private readonly ray: RAPIER.Ray;
  private readonly hit: { distance: number; collider: RAPIER.Collider | null } = { distance: 0, collider: null };
  private readonly losDir: Vec3 = { x: 0, y: 0, z: 0 };

  private constructor(readonly rapier: Rapier) {
    this.world = new rapier.World({ x: 0, y: -9.81, z: 0 });
    this.world.timestep = PHYSICS_DT;
    this.ray = new rapier.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 });
  }

  /** O WASM do Rapier precisa ser inicializado antes de qualquer uso. */
  static async create(): Promise<Physics> {
    await RAPIER.init();
    return new Physics(RAPIER);
  }

  /** Collider estático em forma de caixa, opcionalmente girado no eixo Y. */
  addStaticBox(center: Vec3, halfExtents: Vec3, rotY = 0): RAPIER.Collider {
    const desc = this.rapier.ColliderDesc.cuboid(halfExtents.x, halfExtents.y, halfExtents.z)
      .setTranslation(center.x, center.y, center.z)
      .setFriction(0.9);
    if (rotY !== 0) desc.setRotation({ x: 0, y: Math.sin(rotY / 2), z: 0, w: Math.cos(rotY / 2) });
    return this.world.createCollider(desc);
  }

  removeColliders(colliders: readonly RAPIER.Collider[]): void {
    for (const c of colliders) this.world.removeCollider(c, false);
  }

  /**
   * Atualiza a estrutura de consultas (raycasts) com colliders recém-criados.
   * O Rapier só faz isso no `step()`; aqui damos um passo sem nada dinâmico na cena.
   */
  refreshQueries(): void {
    this.world.step();
  }

  /** Raycast contra a geometria estática (ignora o jogador). `dir` precisa estar normalizado. */
  castRay(origin: Vec3, dir: Vec3, maxDistance: number): RayHit | null {
    const o = this.ray.origin;
    const d = this.ray.dir;
    o.x = origin.x;
    o.y = origin.y;
    o.z = origin.z;
    d.x = dir.x;
    d.y = dir.y;
    d.z = dir.z;
    const h = this.world.castRay(this.ray, maxDistance, true, undefined, undefined, undefined, this.excludeBody);
    if (!h) return null;
    this.hit.distance = h.timeOfImpact;
    this.hit.collider = h.collider;
    return this.hit as RayHit;
  }

  /** Linha de visão livre entre dois pontos? */
  lineOfSight(a: Vec3, b: Vec3, tolerance = 0.3): boolean {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dz = b.z - a.z;
    const dist = Math.hypot(dx, dy, dz);
    if (dist < 1e-3) return true;
    const dir = this.losDir;
    dir.x = dx / dist;
    dir.y = dy / dist;
    dir.z = dz / dist;
    const hit = this.castRay(a, dir, dist);
    return !hit || hit.distance >= dist - tolerance;
  }

  /**
   * Avança a simulação em passos fixos.
   * @param onStep callback chamado antes de cada `world.step()` (ex.: controle do player)
   * @returns alpha de interpolação entre o último estado e o próximo
   */
  update(frameDt: number, onStep: (dt: number) => void): number {
    this.accumulator += Math.min(frameDt, 0.25); // evita "espiral da morte" após travadas
    while (this.accumulator >= PHYSICS_DT) {
      onStep(PHYSICS_DT);
      this.world.step();
      this.accumulator -= PHYSICS_DT;
    }
    return this.accumulator / PHYSICS_DT;
  }
}
