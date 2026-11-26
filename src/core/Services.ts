import type * as THREE from 'three';
import type { Physics } from '@/physics/Physics';
import type { PlayerController } from '@/player/PlayerController';
import type { Flashlight } from '@/player/Flashlight';
import type { World } from '@/world/World';
import type { LightSystem } from '@/world/LightSystem';
import type { AudioEngine } from '@/audio/AudioEngine';
import type { Hud } from '@/ui/Hud';
import type { Director } from '@/entities/Director';
import type { EntityContext } from '@/entities/Entity';
import type { PostFX } from '@/render/PostFX';
import type { Environment } from './Environment';
import type { PlayerVitals } from './PlayerVitals';

/** Relógios do jogo (s). `elapsed` avança no menu e no jogo; `tape` é o contador da fita gravando. */
export class GameClock {
  elapsed = 0;
  tape = 0;
}

/** Estado da aplicação (telas), independente do nível. */
export type AppState = 'boot' | 'menu' | 'intro' | 'play' | 'paused' | 'dead';

/** Tudo que os modos de jogo precisam: injetado uma vez, sem singletons globais. */
export interface Services {
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly physics: Physics;
  readonly world: World;
  readonly lights: LightSystem;
  readonly player: PlayerController;
  readonly flashlight: Flashlight;
  readonly post: PostFX;
  readonly audio: AudioEngine;
  readonly hud: Hud;
  readonly director: Director;
  readonly environment: Environment;
  readonly vitals: PlayerVitals;
  readonly clock: GameClock;
  readonly entityContext: EntityContext;
}

/** O que um modo de jogo pode pedir à aplicação. */
export interface ModeHost {
  readonly state: AppState;
  /** Porta/marca "!" encontrada: ir já para o Level !. */
  enterLevelExclamation(): void;
  /** Chegou ao fim do Level !. */
  win(): void;
  /** Passagem para o Level 37 (porta úmida, escadaria alagada, escotilha, cortina de vapor). */
  enterLevel37(from: 0 | 1 | 2 | '!'): void;
  /** Nadou por um túnel no fundo de uma piscina do Level 37. */
  leavePool(to: 1 | 2): void;
  /** Passagem para o Level 94 (pintura no papel rasgado, porta branca, bueiro, porta verde, porta seca do 37). */
  enterLevel94(from: 0 | 1 | 2 | '!' | 37): void;
  /** Desceu ao porão da casa escura do Level 94. */
  leaveMotion(to: 1 | 2): void;
  /** Passagem para o Level 188 (porta de metal, elevador de carga, porta de manutenção, casa de brinquedo, vidro fosco, saída do Level !). */
  enterLevel188(from: 0 | 1 | 2 | '!' | 37 | 94): void;
  /** Desceu pela escada de emergência do Level 188. */
  leaveCourtyard(to: 1 | 2): void;
  /** Saída para um nível seguro: fim da gravação. */
  escape(title: string, sub: string): void;
}
