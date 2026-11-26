import * as THREE from 'three';

// Paletas por nível (zona 0 = Level 0, 1 = Level 1, 2 = Level 2)
const FOG_COLORS = [new THREE.Color(0x2a2410), new THREE.Color(0x0c0f13), new THREE.Color(0x120e0a)] as const;
const SKY_COLORS = [new THREE.Color(0xfff2c0), new THREE.Color(0x9fb2c4), new THREE.Color(0x9a8458)] as const;
const GROUND_COLORS = [new THREE.Color(0x8a7630), new THREE.Color(0x1c2024), new THREE.Color(0x221a12)] as const;
const AMBIENT = [0.9, 0.22, 0.13] as const;
/** Densidade de FogExp2 por nível: setores comuns e setores com neblina/vapor. */
const FOG_DENSITY_NORMAL = [0.024, 0.045, 0.06] as const;
const FOG_DENSITY_SECTOR = [0.024, 0.075, 0.13] as const;
const GROUND_FOG_TINT_L1 = new THREE.Color(0.55, 0.6, 0.66);
const GROUND_FOG_TINT_STEAM = new THREE.Color(0.78, 0.75, 0.68);

const DUST = {
  warm: new THREE.Color(1, 0.93, 0.78),
  cold: new THREE.Color(0.85, 0.92, 1),
  hot: new THREE.Color(1, 0.8, 0.55),
  red: new THREE.Color(1, 0.55, 0.5),
};

// Level !
const RUN_FOG = new THREE.Color(0x170404);
const RUN_SKY = new THREE.Color(0.75, 0.12, 0.08);
const RUN_GROUND = new THREE.Color(0.12, 0.02, 0.02);
const RUN_FOG_DENSITY = 0.032;
const RUN_AMBIENT = 0.2;

// Level 37: ar limpo e claro; debaixo d'água, azul-piscina denso (turvo e verde na água estagnada)
const POOL_FOG = new THREE.Color(0xcfe9ec);
const POOL_FOG_MURK = new THREE.Color(0x5d6a4c);
const POOL_UNDER = new THREE.Color(0x0e6d7c);
const POOL_UNDER_MURK = new THREE.Color(0x26301a);
const POOL_SKY = new THREE.Color(0xf4ffff);
const POOL_SKY_MURK = new THREE.Color(0xa8b890);
const POOL_GROUND = new THREE.Color(0x5fc4d2);
const POOL_GROUND_MURK = new THREE.Color(0x3a4428);

// Level 94: dia de estúdio (céu liso, luz uniforme, quase sem sombra) e noite fria e sem estrelas
const MOTION_FOG_DAY = new THREE.Color(0xc4e4fb);
const MOTION_FOG_DUSK = new THREE.Color(0xe2a07c);
const MOTION_FOG_NIGHT = new THREE.Color(0x05070d);
const MOTION_SKY_DAY = new THREE.Color(0xf2f9ff);
const MOTION_SKY_NIGHT = new THREE.Color(0x4a5a82);
const MOTION_GROUND_DAY = new THREE.Color(0xb4dc8a);
const MOTION_GROUND_NIGHT = new THREE.Color(0x07080c);

// Level 188: claraboia fosca, azul-acinzentado frio; corredores quase no breu
const COURT_FOG = new THREE.Color(0x1d2733);
const COURT_FOG_IN = new THREE.Color(0x07090b);
const COURT_SKY = new THREE.Color(0x8ea4bd);
const COURT_GROUND = new THREE.Color(0x262e36);

/** Quão rápido a densidade da neblina acompanha a mudança de setor (1/s). */
const FOG_FOLLOW_RATE = 0.5;

/** Interpola uma paleta de 3 cores pela zona 0..2. */
function paletteAt(colors: readonly THREE.Color[], zone: number, out: THREE.Color): THREE.Color {
  const z = Math.max(0, Math.min(2, zone));
  const i = Math.min(1, Math.floor(z));
  const a = colors[i];
  const b = colors[i + 1];
  if (!a || !b) return out;
  return out.copy(a).lerp(b, z - i);
}

function scalarAt(values: readonly number[], zone: number): number {
  const z = Math.max(0, Math.min(2, zone));
  const i = Math.min(1, Math.floor(z));
  return THREE.MathUtils.lerp(values[i] ?? 0, values[i + 1] ?? 0, z - i);
}

export interface GroundFogUniforms {
  [name: string]: THREE.IUniform;
}

/** Neblina, luz ambiente e fundo da cena; uma única fonte de verdade para as paletas. */
export class Environment {
  readonly hemi = new THREE.HemisphereLight(0xffffff, 0x000000, 1);
  readonly fog = new THREE.FogExp2(0x000000, 0.03);
  private readonly background = new THREE.Color();
  private fogDensity: number = FOG_DENSITY_NORMAL[0];

  constructor(scene: THREE.Scene) {
    scene.add(this.hemi);
    scene.fog = this.fog;
    scene.background = this.background;
  }

  /**
   * Mundo em chunks: mistura as paletas pela zona e escurece no apagão.
   * @param snap pula a suavização (troca instantânea de nível)
   */
  applyZone(zone: number, fogSector: boolean, blackout: number, dt: number, snap = false): void {
    const want = scalarAt(fogSector ? FOG_DENSITY_SECTOR : FOG_DENSITY_NORMAL, zone);
    this.fogDensity = snap ? want : this.fogDensity + (want - this.fogDensity) * Math.min(1, dt * FOG_FOLLOW_RATE);
    this.fog.density = this.fogDensity;
    paletteAt(FOG_COLORS, zone, this.fog.color).multiplyScalar(1 - blackout * 0.85);
    this.background.copy(this.fog.color);
    paletteAt(SKY_COLORS, zone, this.hemi.color);
    paletteAt(GROUND_COLORS, zone, this.hemi.groundColor);
    this.hemi.intensity = scalarAt(AMBIENT, zone) * (1 - blackout * 0.95);
  }

  /** Uniforms da neblina rasteira/vapor que dependem da zona e da luz. */
  applyGroundFog(u: GroundFogUniforms, zone: number, blackout: number, elapsed: number, camera: THREE.Vector3, flashlightOn: boolean): void {
    (u.uTime as THREE.IUniform).value = elapsed;
    ((u.uCam as THREE.IUniform).value as THREE.Vector3).copy(camera);
    (u.uLight as THREE.IUniform).value = THREE.MathUtils.lerp(0.5, 0.35, Math.min(1, zone)) * (1 - blackout * 0.9) + (flashlightOn ? 0.08 : 0);
    ((u.uColor as THREE.IUniform).value as THREE.Color).copy(GROUND_FOG_TINT_L1).lerp(GROUND_FOG_TINT_STEAM, Math.max(0, Math.min(1, zone - 1)));
  }

  /** Level !: vermelho de emergência fixo. */
  applyRun(): void {
    this.fog.density = RUN_FOG_DENSITY;
    this.fog.color.copy(RUN_FOG);
    this.background.copy(RUN_FOG);
    this.hemi.color.copy(RUN_SKY);
    this.hemi.groundColor.copy(RUN_GROUND);
    this.hemi.intensity = RUN_AMBIENT;
  }

  /** Level 37: claro e limpo; `under` = câmera debaixo d'água, `murk` 0..1 = água estagnada. */
  applyPool(under: boolean, murk: number): void {
    const m = Math.max(0, Math.min(1, murk));
    this.fogDensity = under ? THREE.MathUtils.lerp(0.085, 0.3, m) : THREE.MathUtils.lerp(0.0105, 0.032, m);
    this.fog.density = this.fogDensity;
    if (under) this.fog.color.copy(POOL_UNDER).lerp(POOL_UNDER_MURK, m);
    else this.fog.color.copy(POOL_FOG).lerp(POOL_FOG_MURK, m);
    this.background.copy(this.fog.color);
    this.hemi.color.copy(POOL_SKY).lerp(POOL_SKY_MURK, m);
    this.hemi.groundColor.copy(POOL_GROUND).lerp(POOL_GROUND_MURK, m);
    this.hemi.intensity = THREE.MathUtils.lerp(1.35, 0.5, m) * (under ? 0.75 : 1);
  }

  /**
   * Level 94. `night` 0 = dia, 1 = noite; `dusk` 0..1 = tom alaranjado do pôr do sol (rápido).
   * Devolve a cor do horizonte (para o céu).
   */
  applyMotion(night: number, dusk: number, indoors: number): THREE.Color {
    const n = Math.max(0, Math.min(1, night));
    this.fog.color.copy(MOTION_FOG_DAY).lerp(MOTION_FOG_DUSK, dusk).lerp(MOTION_FOG_NIGHT, n);
    this.fogDensity = THREE.MathUtils.lerp(0.0095, 0.03, n);
    this.fog.density = this.fogDensity;
    this.background.copy(this.fog.color);
    this.hemi.color.copy(MOTION_SKY_DAY).lerp(MOTION_SKY_NIGHT, n);
    this.hemi.groundColor.copy(MOTION_GROUND_DAY).lerp(MOTION_GROUND_NIGHT, n);
    this.hemi.intensity = THREE.MathUtils.lerp(2.1, 0.09, n) * (1 - indoors * 0.45);
    return this.fog.color;
  }

  /**
   * Level 188: crepúsculo artificial eterno — azul-acinzentado frio vindo da claraboia.
   * `indoors` 0..1: nos corredores a luz da claraboia não chega (só as fluorescentes).
   */
  applyCourtyard(indoors: number): void {
    const k = Math.max(0, Math.min(1, indoors));
    this.fog.color.copy(COURT_FOG).lerp(COURT_FOG_IN, k);
    // nos corredores a neblina fica um pouco mais densa, mas as janelas do outro lado do pátio seguem visíveis
    this.fogDensity = THREE.MathUtils.lerp(0.0125, 0.02, k);
    this.fog.density = this.fogDensity;
    this.background.copy(this.fog.color);
    this.hemi.color.copy(COURT_SKY);
    this.hemi.groundColor.copy(COURT_GROUND);
    this.hemi.intensity = THREE.MathUtils.lerp(0.95, 0.08, k);
  }

  static dustColor(zone: number, run: boolean): THREE.Color {
    if (run) return DUST.red;
    return zone > 1.4 ? DUST.hot : zone > 0.5 ? DUST.cold : DUST.warm;
  }
}
