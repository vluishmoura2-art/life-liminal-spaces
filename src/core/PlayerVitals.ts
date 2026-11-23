import type * as THREE from 'three';
import type { AudioEngine } from '@/audio/AudioEngine';
import type { PostFX } from '@/render/PostFX';
import type { PlayerController } from '@/player/PlayerController';
import type { Flashlight } from '@/player/Flashlight';
import type { GameClock } from './Services';

const MAX_HEALTH = 100;
/** Segundos sem levar dano até começar a regenerar. */
const REGEN_DELAY_S = 6;
const REGEN_PER_S = 1.5;
const WATER_HEAL = 40;
/** Quanto a fita "suja" com a vida baixa (estática extra em vida 0). */
const LOW_HEALTH_STATIC = 0.22;
/** Empurrão ao levar um golpe (m). */
const KNOCKBACK_M = 0.9;

/** Saúde, Água de Amêndoa e as reações ao dano (som, fita, câmera, lanterna). */
export class PlayerVitals {
  health = MAX_HEALTH;
  water = 0;
  private lastDamageAt = -Infinity;
  onDeath?: () => void;

  constructor(
    private readonly clock: GameClock,
    private readonly audio: AudioEngine,
    private readonly post: PostFX,
    private readonly player: PlayerController,
    private readonly flashlight: Flashlight,
  ) {}

  get dead(): boolean {
    return this.health <= 0;
  }

  /** Regenera devagar e devolve a estática extra que a fita deve mostrar. */
  update(dt: number): number {
    if (this.clock.elapsed - this.lastDamageAt > REGEN_DELAY_S) this.health = Math.min(MAX_HEALTH, this.health + dt * REGEN_PER_S);
    return (1 - Math.max(0, this.health) / MAX_HEALTH) * LOW_HEALTH_STATIC;
  }

  /** Golpe de entidade: dano, estalo, estática, câmera sacudindo e empurrão para longe da origem. */
  hit(amount: number, from: THREE.Vector3): void {
    this.health -= amount;
    this.lastDamageAt = this.clock.elapsed;
    this.audio.hurt();
    this.post.vhs.burst(0.9);
    this.post.vhs.glitch(0.6);
    this.player.shake(1.2);
    this.flashlight.stutter(0.8);
    const dx = this.player.position.x - from.x;
    const dz = this.player.position.z - from.z;
    const len = Math.hypot(dx, dz) || 1;
    this.player.push((dx / len) * KNOCKBACK_M, (dz / len) * KNOCKBACK_M);
    this.checkDeath();
  }

  /** Dano contínuo (horda em cima do jogador). */
  drain(perSecond: number, dt: number): void {
    this.health -= perSecond * dt;
    this.lastDamageAt = this.clock.elapsed;
    this.post.vhs.burst(1);
    this.player.shake(dt * 8);
    this.checkDeath();
  }

  /** Dano lento e silencioso (afogamento, água estagnada): sem tranco de câmera. */
  sap(perSecond: number, dt: number): void {
    this.health -= perSecond * dt;
    this.lastDamageAt = this.clock.elapsed;
    this.checkDeath();
  }

  heal(amount: number): void {
    this.health = Math.min(MAX_HEALTH, this.health + amount);
  }

  /** Q: bebe uma Água de Amêndoa guardada. Retorna se bebeu. */
  drinkWater(): boolean {
    if (this.water <= 0 || this.health >= MAX_HEALTH) return false;
    this.water--;
    this.heal(WATER_HEAL);
    this.audio.drink();
    return true;
  }

  private checkDeath(): void {
    if (this.health <= 0) this.onDeath?.();
  }
}
