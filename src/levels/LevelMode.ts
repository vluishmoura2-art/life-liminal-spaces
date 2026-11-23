import type * as THREE from 'three';
import type { LevelId } from '@/core/config';
import type { Surface } from '@/world/World';

/**
 * Um modo de jogo é dono de um tipo de nível (mundo em chunks ou o corredor do Level !)
 * e sabe atualizá-lo em duas situações: com o jogador jogando e, no menu, como pano de fundo
 * da câmera de segurança.
 */
export interface LevelMode {
  /** Nível mostrado no cartão de entrada / HUD agora. */
  readonly currentLevel: LevelId;
  /** Menu: só o cenário (luzes, ambiente, som), sem jogador. */
  updateIdle(dt: number, focus: THREE.Vector3): void;
  /** Partida em andamento (cartão de entrada ou jogando). */
  updatePlay(dt: number): void;
  /** Teclas de ação específicas do modo. Retorna se tratou a tecla. */
  onKey(code: string): boolean;
  /** Texto extra no canto do HUD. */
  hudExtra(): string | undefined;
  /** Zona usada pelo áudio/ambiente (0..2). */
  readonly zone: number;
  readonly isRun: boolean;
  /** Piso para o som dos passos (quando o modo não usa o mundo em chunks). */
  surfaceAt?(x: number, z: number): Surface;
}
