/** Identificador de nível: 0, 1 e 2 são o mundo em chunks; '!' é o corredor do Level !; 37 são as Poolrooms. */
export type LevelId = 0 | 1 | 2 | '!' | 37 | 94 | 188;
export type WorldLevel = 0 | 1 | 2;

/** Maior passo de tempo aceito por quadro (s): travadas não teleportam nada. */
export const MAX_FRAME_DT = 0.1;
/** O OSD do HUD é reescrito no máximo nesta frequência (o DOM é caro). */
export const HUD_UPDATE_INTERVAL_S = 0.1;

/** Segundos andando no Level 0 até o mundo começar a virar Level 1. */
export const DEFAULT_TRANSITION_L0_SECONDS = 600;
/** Segundos explorando o Level 1 até os túneis de manutenção começarem a fechar o espaço. */
export const DEFAULT_TRANSITION_L1_SECONDS = 480;
/** Metros percorridos durante os quais a zona dos chunks novos vai de ~0 a 1. */
export const TRANSITION_RAMP_METERS = 150;

export interface LaunchOptions {
  readonly startLevel: LevelId;
  /** Pula boot/menu/cartão (testes automatizados). */
  readonly skipIntro: boolean;
  readonly transitionL0Seconds: number;
  readonly transitionL1Seconds: number;
}

/** Lê os parâmetros de depuração da URL (?level=0|1|2|!|37|94|188, ?nointro, ?transition=N, ?transition2=N). */
export function readLaunchOptions(search: string): LaunchOptions {
  const params = new URLSearchParams(search);
  const raw = params.get('level');
  const startLevel: LevelId = raw === '!' ? '!' : raw === '37' ? 37 : raw === '94' ? 94 : raw === '188' ? 188 : raw === '1' ? 1 : raw === '2' ? 2 : 0;
  return {
    startLevel,
    skipIntro: params.has('nointro'),
    transitionL0Seconds: Number(params.get('transition') ?? DEFAULT_TRANSITION_L0_SECONDS),
    transitionL1Seconds: Number(params.get('transition2') ?? DEFAULT_TRANSITION_L1_SECONDS),
  };
}
