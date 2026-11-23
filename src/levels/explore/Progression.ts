import { TRANSITION_RAMP_METERS, type WorldLevel } from '@/core/config';
import { smoothstep } from '@/world/rng';
import { isL2, type ChunkInfo } from '@/world/ChunkGenerator';

export type ExplorePhase = 'L0' | 'toL1' | 'L1' | 'toL2' | 'L2';

const PHASE_LEVEL: Record<ExplorePhase, WorldLevel> = { L0: 0, toL1: 0, L1: 1, toL2: 1, L2: 2 };
const PHASE_OF: Record<WorldLevel, ExplorePhase> = { 0: 'L0', 1: 'L1', 2: 'L2' };
/** Quanto a zona dos chunks novos já começa avançada ao iniciar a rampa. */
const RAMP_HEAD_START = 0.12;
const RAMP_GAIN = 0.95;
/** Jogador "explorando" = andando acima disso (m/s). */
const MOVING_SPEED = 0.5;

export interface ProgressionWorld {
  newChunkT: number;
  minLoadedT(): number;
}

export interface ProgressionEvents {
  /** A rampa começou (mundo vai se transformar). */
  onTransitionStart(): void;
  /** Entrou de vez no nível. */
  onEnterLevel(level: 1 | 2): void;
}

/**
 * Regras de progressão do Modo Exploração:
 * - X segundos andando no Level 0 → os chunks gerados dali em diante viram Level 1 aos poucos;
 * - Y segundos explorando o Level 1 → os corredores viram túneis de manutenção (Level 2).
 * A rampa é por distância percorrida, sem tela de carregamento.
 */
export class Progression {
  phase: ExplorePhase = 'L0';
  enabled = true;
  private movingSeconds = 0;
  private rampStartDistance = 0;

  constructor(
    private readonly secondsInL0: number,
    private readonly secondsInL1: number,
    private readonly events: ProgressionEvents,
  ) {}

  get level(): WorldLevel {
    return PHASE_LEVEL[this.phase];
  }

  get inTransition(): boolean {
    return this.phase === 'toL1' || this.phase === 'toL2';
  }

  reset(level: WorldLevel, enabled: boolean): void {
    this.phase = PHASE_OF[level];
    this.enabled = enabled;
    this.movingSeconds = 0;
  }

  /** Depuração: pula direto para o começo da próxima transição. */
  skipTimer(): void {
    this.movingSeconds = Infinity;
  }

  update(dt: number, playing: boolean, speed: number, distance: number, here: ChunkInfo, world: ProgressionWorld): void {
    const moving = playing && speed > MOVING_SPEED && this.enabled;
    switch (this.phase) {
      case 'L0':
      case 'L1': {
        if (moving) this.movingSeconds += dt;
        const limit = this.phase === 'L0' ? this.secondsInL0 : this.secondsInL1;
        if (this.movingSeconds >= limit) {
          this.phase = this.phase === 'L0' ? 'toL1' : 'toL2';
          this.rampStartDistance = distance;
          this.events.onTransitionStart();
        }
        break;
      }
      case 'toL1':
      case 'toL2': {
        const base = this.phase === 'toL1' ? 0 : 1;
        const target = (base + 1) as 1 | 2;
        const progress = (distance - this.rampStartDistance) / TRANSITION_RAMP_METERS;
        world.newChunkT = base + Math.min(1, RAMP_HEAD_START + smoothstep(0, 1, progress) * RAMP_GAIN);
        const arrived = target === 1 ? here.kind !== 'L0' : isL2(here.kind);
        // Entra de vez quando o chunk sob o jogador e quase todo o entorno já são do nível novo
        if (world.newChunkT >= target && here.t >= target && arrived && world.minLoadedT() > target - 0.4) {
          this.phase = PHASE_OF[target];
          this.movingSeconds = 0;
          this.events.onEnterLevel(target);
        }
        break;
      }
      default:
        break;
    }
  }
}
