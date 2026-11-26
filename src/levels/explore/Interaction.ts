import * as THREE from 'three';
import type { Crate, Portal } from '@/world/ChunkGenerator';
import type { Services } from '@/core/Services';
import type { LoopHandle } from '@/audio/AudioEngine';
import { smoothstep } from '@/world/rng';

/** Alcance do braço para abrir caixas e tocar marcas (m). */
const REACH_M = 2.4;
const LID_OPEN_ANGLE = -1.9;
const LID_OPEN_SPEED = 1.8;

const PROMPT_CRATE = '[E] ABRIR';
const PROMPT_DOOR = '[E] ABRIR PORTA DE EMERGÊNCIA';
const PROMPT_MARK = '[E] TOCAR NA MARCA "!"';
/** Passagens para o Level 37, o Level 94 e o Level 188, conforme o nível onde aparecem. */
const PROMPT_LOOK: Record<NonNullable<Portal['look']>, string> = {
  door: '[E] ABRIR A PORTA DE METAL ÚMIDA',
  stairs: '[E] DESCER A ESCADARIA ALAGADA',
  hatch: '[E] ATRAVESSAR A ESCOTILHA',
  painting: '[E] ATRAVESSAR O DESENHO NA PAREDE',
  whiteDoor: '[E] ABRIR A PORTA DE EMERGÊNCIA BRANCA',
  ladder: '[E] SUBIR A ESCADA DE SERVIÇO',
  bareWall: '[E] ABRIR A PORTA DE METAL PESADA',
  freight: '[E] ENTRAR NO ELEVADOR DE CARGA',
  humDoor: '[E] ABRIR A PORTA DE MANUTENÇÃO',
};
/** Até onde se ouve o zumbido agudo dos canos sobre a porta de manutenção (m). */
const WHINE_RADIUS = 16;

/** O que o jogador está mirando de perto: caixote com suprimentos ou passagem para o Level !. */
export class Interaction {
  private crate: Crate | null = null;
  private portal: Portal | null = null;
  private readonly eye = new THREE.Vector3();
  private readonly look = new THREE.Vector3();
  onPortal?: (portal: Portal) => void;
  private whine: LoopHandle | null = null;
  private readonly whinePos = new THREE.Vector3();

  constructor(private readonly s: Services) {}

  update(dt: number, playing: boolean): void {
    const { camera, physics, world, hud } = this.s;
    camera.getWorldPosition(this.eye);
    camera.getWorldDirection(this.look);
    const hit = physics.castRay(this.eye, this.look, REACH_M);
    const handle = hit ? hit.collider.handle : -1;
    const crate = world.crateByCollider.get(handle) ?? null;
    this.crate = crate && !crate.opened ? crate : null;
    this.portal = world.portalByCollider.get(handle) ?? null;
    hud.prompt(!playing ? null : this.portal ? this.portalPrompt(this.portal) : this.crate ? PROMPT_CRATE : null);
    this.animateLids(dt);
    this.updateWhine();
  }

  /** Os canos sobre a porta de manutenção (Level 2 → 188) zumbem agudo: dá para achá-la pelo som. */
  private updateWhine(): void {
    const { world, player, audio } = this.s;
    let best = WHINE_RADIUS * WHINE_RADIUS;
    let found = false;
    for (const p of world.portalByCollider.values()) {
      if (p.look !== 'humDoor') continue;
      const t = p.collider.translation();
      const d = (t.x - player.position.x) ** 2 + (t.z - player.position.z) ** 2;
      if (d < best) {
        best = d;
        found = true;
        this.whinePos.set(t.x, 2.4, t.z);
      }
    }
    if (!found) {
      this.whine?.setGain(0, 0.5);
      return;
    }
    if (!this.whine && audio.running) this.whine = audio.loop('whine', this.whinePos);
    this.whine?.setPosition(this.whinePos);
    this.whine?.setGain(0.05 * (1 - Math.sqrt(best) / WHINE_RADIUS), 0.4);
  }

  /** Silencia o zumbido dos canos (troca de nível). */
  mute(): void {
    this.whine?.stop();
    this.whine = null;
  }

  /** E: abre o caixote mirado ou atravessa a passagem "!". */
  use(): void {
    if (this.portal) {
      const p = this.portal;
      this.portal = null;
      this.onPortal?.(p);
      return;
    }
    const c = this.crate;
    if (!c) return;
    const { world, audio, hud, vitals, flashlight } = this.s;
    c.opened = true;
    world.markOpened(c);
    audio.pickup();
    if (c.loot === 'water') {
      vitals.water++;
      hud.toast('+1 ÁGUA DE AMÊNDOA');
    } else if (c.loot === 'battery') {
      flashlight.recharge();
      hud.toast('PILHAS NOVAS — LANTERNA 100%');
    } else hud.toast('VAZIO');
    c.loot = null;
  }

  private portalPrompt(p: Portal): string {
    if (p.kind === 'pool' || p.kind === 'motion' || p.kind === 'court') return PROMPT_LOOK[p.look ?? 'door'];
    return p.kind === 'door' ? PROMPT_DOOR : PROMPT_MARK;
  }

  private animateLids(dt: number): void {
    for (const c of this.s.world.crateByCollider.values()) {
      if (!c.opened || c.anim >= 1) continue;
      c.anim = Math.min(1, c.anim + dt * LID_OPEN_SPEED);
      c.lid.rotation.x = LID_OPEN_ANGLE * smoothstep(0, 1, c.anim);
    }
  }
}
