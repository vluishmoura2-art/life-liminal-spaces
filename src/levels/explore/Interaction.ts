import * as THREE from 'three';
import type { Crate, Portal } from '@/world/ChunkGenerator';
import type { Services } from '@/core/Services';
import { smoothstep } from '@/world/rng';

/** Alcance do braço para abrir caixas e tocar marcas (m). */
const REACH_M = 2.4;
const LID_OPEN_ANGLE = -1.9;
const LID_OPEN_SPEED = 1.8;

const PROMPT_CRATE = '[E] ABRIR';
const PROMPT_DOOR = '[E] ABRIR PORTA DE EMERGÊNCIA';
const PROMPT_MARK = '[E] TOCAR NA MARCA "!"';
/** Passagens para o Level 37 e o Level 94, conforme o nível onde aparecem. */
const PROMPT_LOOK: Record<NonNullable<Portal['look']>, string> = {
  door: '[E] ABRIR A PORTA DE METAL ÚMIDA',
  stairs: '[E] DESCER A ESCADARIA ALAGADA',
  hatch: '[E] ATRAVESSAR A ESCOTILHA',
  painting: '[E] ATRAVESSAR O DESENHO NA PAREDE',
  whiteDoor: '[E] ABRIR A PORTA DE EMERGÊNCIA BRANCA',
  ladder: '[E] SUBIR A ESCADA DE SERVIÇO',
};

/** O que o jogador está mirando de perto: caixote com suprimentos ou passagem para o Level !. */
export class Interaction {
  private crate: Crate | null = null;
  private portal: Portal | null = null;
  private readonly eye = new THREE.Vector3();
  private readonly look = new THREE.Vector3();
  onPortal?: (portal: Portal) => void;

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
    if (p.kind === 'pool' || p.kind === 'motion') return PROMPT_LOOK[p.look ?? 'door'];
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
