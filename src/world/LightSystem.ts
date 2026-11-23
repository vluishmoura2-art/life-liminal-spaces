import * as THREE from 'three';
import { hash3 } from './rng';

/** Uma luminária no teto. A malha emissiva é uma instância; a luz real vem do pool. */
export interface Fixture {
  readonly pos: THREE.Vector3;
  readonly color: THREE.Color;
  /** Intensidade da PointLight quando acesa (candela). */
  readonly brightness: number;
  /** Fica piscando de forma irregular. */
  readonly broken: boolean;
  /** Queimada: nunca acende. */
  readonly dead: boolean;
  readonly phase: number;
  /** Giroflex de emergência: pulsa como se girasse. */
  readonly beacon?: boolean;
  readonly mesh: THREE.InstancedMesh;
  readonly index: number;
  /** Brilho atual 0..1 (calculado todo frame). */
  power: number;
  written: number;
}

interface BlackoutState {
  active: boolean;
  center: THREE.Vector3;
  radius: number;
  /** Momento (elapsed) em que as luzes começam a voltar. */
  restoreAt: number;
  /** Duração da sequência de religamento (piscadas). */
  restoreDuration: number;
}

/** Luzes pontuais reais simultâneas: cada uma custa um laço a mais em todo pixel iluminado. */
const POOL_SIZE = 6;
const POOL_LIGHT_RANGE = 16;
const EMISSIVE_SCALE = 3.2;
const tmpColor = new THREE.Color();

/**
 * Gerencia todas as luminárias carregadas:
 * - calcula flicker/queimadas/apagões por luminária
 * - atualiza a cor das instâncias emissivas (o bloom faz o resto)
 * - posiciona um pool fixo de PointLights nas luminárias acesas mais próximas
 *   (número de luzes constante = sem recompilar shaders)
 */
export class LightSystem {
  private readonly fixtures = new Set<Fixture>();
  private readonly pool: THREE.PointLight[] = [];
  private readonly dirty = new Set<THREE.InstancedMesh>();
  /** As POOL_SIZE luminárias acesas mais próximas (arrays pré-alocados: zero alocação por quadro). */
  private readonly nearestF: (Fixture | null)[] = new Array<Fixture | null>(POOL_SIZE).fill(null);
  private readonly nearestD = new Float64Array(POOL_SIZE);
  private nearestCount = 0;
  /** Luz do pool emprestada (não recebe luminárias enquanto estiver emprestada). */
  private reserved: THREE.PointLight | null = null;

  readonly blackout: BlackoutState = {
    active: false,
    center: new THREE.Vector3(),
    radius: 0,
    restoreAt: 0,
    restoreDuration: 2.2,
  };

  /** Multiplicador global das luminárias (Level 94: os postes só acendem à noite). */
  dim = 1;
  /** Luminária que pisca de leve (a do corredor da câmera de segurança no menu). */
  gentle: Fixture | null = null;
  onBlackoutStart?: () => void;
  onRestoreStart?: () => void;
  onRestoreEnd?: () => void;
  private restoring = false;
  private elapsed = 0;

  constructor(scene: THREE.Scene) {
    for (let i = 0; i < POOL_SIZE; i++) {
      const light = new THREE.PointLight(0xffffff, 0, POOL_LIGHT_RANGE, 2);
      light.castShadow = false;
      scene.add(light);
      this.pool.push(light);
    }
  }

  /**
   * Empresta a última luz do pool para outro uso (ex.: estrobo da horda), sem criar luz nova:
   * o número de luzes da cena fica constante e nenhum shader é recompilado.
   */
  borrowLight(): THREE.PointLight {
    const light = this.pool[this.pool.length - 1];
    if (!light) throw new Error('pool de luzes vazio');
    this.reserved = light;
    return light;
  }

  returnLight(): void {
    if (this.reserved) this.reserved.intensity = 0;
    this.reserved = null;
  }

  add(f: Fixture): void {
    this.fixtures.add(f);
    this.dirty.add(f.mesh);
  }

  remove(list: readonly Fixture[]): void {
    for (const f of list) {
      if (f === this.gentle) this.gentle = null;
      this.fixtures.delete(f);
      this.dirty.delete(f.mesh);
    }
  }

  /** Apaga todas as luminárias num raio em volta de `center` por `duration` segundos. */
  triggerBlackout(center: THREE.Vector3, radius: number, duration: number): void {
    const b = this.blackout;
    b.active = true;
    b.center.copy(center);
    b.radius = radius;
    b.restoreAt = this.elapsed + duration;
    this.restoring = false;
    this.onBlackoutStart?.();
  }

  /** 0 = iluminação normal, 1 = escuridão total de apagão neste ponto. */
  blackoutAt(pos: THREE.Vector3): number {
    const b = this.blackout;
    if (!b.active) return 0;
    const d = Math.hypot(pos.x - b.center.x, pos.z - b.center.z);
    const zone = 1 - THREE.MathUtils.smoothstep(d, b.radius, b.radius + 8);
    if (this.elapsed < b.restoreAt) return zone;
    const k = (this.elapsed - b.restoreAt) / b.restoreDuration;
    return zone * Math.max(0, 1 - k);
  }

  /** Iluminação aproximada vinda do teto num ponto (≈1 sob uma luminária, <0.06 = breu). */
  illuminance(pos: THREE.Vector3): number {
    let sum = 0;
    for (const f of this.fixtures) {
      if (f.power < 0.05) continue;
      const dx = f.pos.x - pos.x;
      const dz = f.pos.z - pos.z;
      const d2 = dx * dx + dz * dz;
      if (d2 > 400) continue;
      sum += f.power / (1 + d2 / 9);
    }
    return sum;
  }

  update(elapsed: number, viewer: THREE.Vector3): void {
    this.elapsed = elapsed;
    const b = this.blackout;
    if (b.active && elapsed >= b.restoreAt && !this.restoring) {
      this.restoring = true;
      this.onRestoreStart?.();
    }
    if (b.active && elapsed >= b.restoreAt + b.restoreDuration) {
      b.active = false;
      this.restoring = false;
      this.onRestoreEnd?.();
    }

    const tick = Math.floor(elapsed * 14);
    const restoreK = this.restoring ? (elapsed - b.restoreAt) / b.restoreDuration : 0;
    this.nearestCount = 0;

    for (const f of this.fixtures) {
      let p = 1;
      if (f.dead) p = 0;
      else if (f.broken) {
        const n = Math.sin(elapsed * 23 + f.phase) * Math.sin(elapsed * 3.7 + f.phase * 1.3) + Math.sin(elapsed * 0.31 + f.phase) * 0.6;
        p = n > 0.75 ? 0.04 : n > 0.55 ? 0.45 : 1;
      }
      if (f.beacon && !f.dead) p = 0.1 + 0.9 * Math.pow(Math.max(0, Math.sin(elapsed * 7.5 + f.phase)), 3);
      if (f === this.gentle) {
        // Quase sempre acesa, com quedas curtas e irregulares
        const dip = hash3(tick, 5, 91) > 0.94 ? 0.25 : hash3(Math.floor(elapsed * 3), 7, 92) > 0.9 ? 0.6 : 1;
        p = (0.88 + 0.12 * Math.sin(elapsed * 1.7)) * dip;
      }
      // Ripple de 120 Hz das reatores magnéticos, quase imperceptível
      p *= (0.97 + 0.03 * Math.sin(elapsed * 90 + f.phase)) * this.dim;

      if (b.active) {
        const d = Math.hypot(f.pos.x - b.center.x, f.pos.z - b.center.z);
        if (d < b.radius) {
          if (!this.restoring) p = 0;
          else if (hash3(tick, Math.floor(f.phase * 1000), 77) > restoreK * 1.15) p *= 0.03; // religando aos trancos
        }
      }

      if (Math.abs(p - f.written) > 0.02) {
        tmpColor.copy(f.color).multiplyScalar(EMISSIVE_SCALE * Math.max(p, 0.015));
        f.mesh.setColorAt(f.index, tmpColor);
        f.written = p;
        this.dirty.add(f.mesh);
      }
      f.power = p;

      if (p > 0.05) {
        const dx = f.pos.x - viewer.x;
        const dz = f.pos.z - viewer.z;
        this.insertNearest(f, dx * dx + dz * dz + (f.pos.y - viewer.y) ** 2);
      }
    }

    for (const mesh of this.dirty) if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    this.dirty.clear();

    for (let i = 0; i < POOL_SIZE; i++) {
      const light = this.pool[i];
      if (!light || light === this.reserved) continue;
      const f = i < this.nearestCount ? this.nearestF[i] : null;
      if (!f) {
        light.intensity = 0;
        continue;
      }
      light.position.set(f.pos.x, f.pos.y - 0.2, f.pos.z);
      light.color.copy(f.color);
      // A luz mais distante do pool some suavemente para não "estalar" quando troca de luminária
      const rankFade = i >= POOL_SIZE - 2 ? 1 - (i - (POOL_SIZE - 3)) * 0.3 : 1;
      light.intensity = f.brightness * f.power * rankFade;
    }
  }

  nearestFixture(pos: THREE.Vector3): Fixture | null {
    let best: Fixture | null = null;
    let bd = Infinity;
    for (const f of this.fixtures) {
      if (f.dead) continue;
      const d = f.pos.distanceToSquared(pos);
      if (d < bd) {
        bd = d;
        best = f;
      }
    }
    return best;
  }

  /** Inserção ordenada numa lista fixa de POOL_SIZE (descarta a mais distante). */
  private insertNearest(f: Fixture, d: number): void {
    const F = this.nearestF;
    const D = this.nearestD;
    let n = this.nearestCount;
    if (n === POOL_SIZE && d >= (D[n - 1] ?? Infinity)) return;
    if (n < POOL_SIZE) n++;
    let i = n - 1;
    while (i > 0 && (D[i - 1] ?? 0) > d) {
      F[i] = F[i - 1] ?? null;
      D[i] = D[i - 1] ?? 0;
      i--;
    }
    F[i] = f;
    D[i] = d;
    this.nearestCount = n;
  }

}
