import * as THREE from 'three';
import type { LoopHandle } from '@/audio/AudioEngine';
import type { Vent } from '@/world/ChunkGenerator';
import type { Services } from '@/core/Services';

/** Raio de busca de vazamentos de vapor (som e calor). */
const VENT_RADIUS = 10;
/** Raio em que as caldeiras vibram (fora disso nem são atualizadas). */
const MACHINE_RADIUS = 25;
/** Distância em que a caldeira esquenta a imagem. */
const MACHINE_HEAT_RADIUS = 7;
const MACHINE_JITTER = 0.008;
/** Jatos de vapor além disso ficam invisíveis (são transparentes: overdraw caro e a neblina já os esconde). */
const STEAM_VISIBLE_RADIUS = 14;
/** Quantas saídas de vapor tocam som ao mesmo tempo (as mais próximas). */
const STEAM_VOICES = 2;

/**
 * Level 2: calor (distorção térmica na fita), jatos de vapor com chiado posicional
 * e caldeiras vibrando com ronco grave. Sem alocações por quadro.
 */
export class HeatAndSteam {
  private readonly vents: Vent[] = [];
  private readonly machines: THREE.Object3D[] = [];
  private readonly steamVoices: LoopHandle[] = [];
  /** Jatos ligados no quadro anterior (para desligar os que saíram do raio). */
  private readonly shownJets: THREE.Object3D[] = [];
  private readonly nearJets: Vent[] = [];
  private machineVoice: LoopHandle | null = null;
  private readonly cam = new THREE.Vector3();
  private readonly byDistance = (a: Vent, b: Vent) => a.pos.distanceToSquared(this.cam) - b.pos.distanceToSquared(this.cam);

  constructor(private readonly s: Services) {}

  /**
   * @param sectorHeat calor base do chunk (0..1)
   * @param light iluminação no ponto (para o vapor ficar visível perto de lâmpadas)
   */
  update(sectorHeat: number, light: number): void {
    const { world, post, clock, flashlight, audio } = this.s;
    this.cam.copy(this.s.camera.position);
    this.updateJetVisibility();
    const vents = world.ventsNear(this.cam, VENT_RADIUS, this.vents);
    vents.sort(this.byDistance);

    let heat = sectorHeat * 0.5;
    const nearestVent = vents[0];
    if (nearestVent) heat += (1 - THREE.MathUtils.smoothstep(nearestVent.pos.distanceTo(this.cam), 0.6, 4.5)) * 0.55;

    const machines = world.machinesNear(this.cam, MACHINE_RADIUS, this.machines);
    let nearestMachine: THREE.Object3D | null = null;
    let nearestMachineDist = Infinity;
    for (const m of machines) {
      const base = m.userData.base as THREE.Vector3 | undefined;
      if (base) {
        m.position.set(
          base.x + (Math.random() - 0.5) * MACHINE_JITTER,
          base.y + (Math.random() - 0.5) * MACHINE_JITTER * 0.75,
          base.z + (Math.random() - 0.5) * MACHINE_JITTER,
        );
      }
      const d = m.position.distanceTo(this.cam);
      if (d < nearestMachineDist) {
        nearestMachineDist = d;
        nearestMachine = m;
      }
    }
    if (nearestMachineDist < MACHINE_HEAT_RADIUS) heat += (1 - nearestMachineDist / MACHINE_HEAT_RADIUS) * 0.35;
    post.vhs.heatTarget = heat;

    const steam = world.steamMaterial.uniforms;
    (steam.uTime as THREE.IUniform).value = clock.elapsed;
    (steam.uLight as THREE.IUniform).value = 0.3 + Math.min(1, light) * 0.4 + (flashlight.on ? 0.25 : 0);

    if (!audio.running) return;
    while (this.steamVoices.length < STEAM_VOICES) this.steamVoices.push(audio.loop('steam', this.cam));
    for (let i = 0; i < this.steamVoices.length; i++) {
      const voice = this.steamVoices[i];
      const vent = vents[i];
      if (!voice) continue;
      if (vent) {
        voice.setPosition(vent.pos);
        voice.setGain(0.45);
      } else voice.setGain(0, 0.5);
    }
    this.machineVoice ??= audio.loop('machine', this.cam);
    if (nearestMachine) {
      this.machineVoice.setPosition(nearestMachine.position);
      this.machineVoice.setGain(0.7);
    } else this.machineVoice.setGain(0, 0.8);
  }

  /** Só os jatos próximos são desenhados. */
  private updateJetVisibility(): void {
    for (const j of this.shownJets) j.visible = false;
    this.shownJets.length = 0;
    for (const v of this.s.world.ventsNear(this.cam, STEAM_VISIBLE_RADIUS, this.nearJets)) {
      v.jet.visible = true;
      this.shownJets.push(v.jet);
    }
  }

  /** Fora do Level 2 / no Level !: tudo em silêncio e sem calor. */
  mute(): void {
    this.s.post.vhs.heatTarget = 0;
    for (const v of this.steamVoices) v.setGain(0, 0.3);
    this.machineVoice?.setGain(0, 0.3);
  }
}
