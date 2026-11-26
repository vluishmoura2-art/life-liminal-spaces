import { LEVEL_CARDS } from './Hud';
import type { LevelId } from '@/core/config';

export interface Tape {
  readonly level: LevelId;
  readonly code: string;
  /** Rótulo da câmera de segurança no monitor. */
  readonly cam: string;
  readonly name: string;
  readonly classLine: string;
  readonly tags: string;
  readonly note: string;
  /** Nível já existe no jogo. */
  readonly available: boolean;
}

/** Arquivo de fitas: todos os níveis catalogados. */
export const TAPES: readonly Tape[] = [
  {
    level: 0,
    code: 'FITA 00',
    cam: 'CAM 01',
    name: 'LEVEL 0: O LOBBY',
    classLine: LEVEL_CARDS[0].lines[0] ?? '',
    tags: LEVEL_CARDS[0].lines[1] ?? '',
    note: 'Carpete úmido, papel de parede amarelo e o zumbido constante das fluorescentes. Labirinto sem fim.',
    available: true,
  },
  {
    level: 1,
    code: 'FITA 01',
    cam: 'CAM 02',
    name: 'LEVEL 1: ZONA HABITÁVEL',
    classLine: LEVEL_CARDS[1].lines[0] ?? '',
    tags: LEVEL_CARDS[1].lines[1] ?? '',
    note: 'Armazém de concreto interminável. Poças, neblina rasteira, apagões e presenças nas sombras.',
    available: true,
  },
  {
    level: 2,
    code: 'FITA 02',
    cam: 'CAM 03',
    name: 'LEVEL 2: SONHOS DE TUBULAÇÃO',
    classLine: LEVEL_CARDS[2].lines[0] ?? '',
    tags: LEVEL_CARDS[2].lines[1] ?? '',
    note: 'Túneis de manutenção estreitos e quentes, cobertos de canos. Vapor, caldeiras e mariposas perto das lâmpadas.',
    available: true,
  },
  {
    level: '!',
    code: 'FITA !',
    cam: 'CAM !!',
    name: 'LEVEL !: CORRA PELA SUA VIDA',
    classLine: LEVEL_CARDS['!'].lines[0] ?? '',
    tags: LEVEL_CARDS['!'].lines[1] ?? '',
    note: 'Um corredor de hospital reto com 10 km. Sirenes, luzes vermelhas e uma horda logo atrás. Não pare. Não olhe para trás.',
    available: true,
  },
  {
    level: 37,
    code: 'FITA 37',
    cam: 'CAM 37',
    name: 'LEVEL 37: SUBLIMITY',
    classLine: LEVEL_CARDS[37].lines[0] ?? '',
    tags: LEVEL_CARDS[37].lines[1] ?? '',
    note: 'As Poolrooms. Azulejos brancos, água morna e cristalina, luz do sol entrando por claraboias inalcançáveis. Silêncio, eco e a sensação de estar sendo observado.',
    available: true,
  },
  {
    level: 94,
    code: 'FITA 94',
    cam: 'CAM 94',
    name: 'LEVEL 94: MOTION',
    classLine: LEVEL_CARDS[94].lines[0] ?? '',
    tags: LEVEL_CARDS[94].lines[1] ?? '',
    note: 'Um bairro de maquete sob um céu azul perfeito demais, colinas aparadas e um castelo de vidro no horizonte. Quando o sol se põe, as Animations saem para as ruas. Abrigue-se antes do anoitecer.',
    available: true,
  },
  {
    level: 188,
    code: 'FITA 188',
    cam: 'CAM 188',
    name: 'LEVEL 188: THE COURTYARD OF WINDOWS',
    classLine: LEVEL_CARDS[188].lines[0] ?? '',
    tags: LEVEL_CARDS[188].lines[1] ?? '',
    note: 'Um pátio de hotel brutalista fechado por quinze andares de janelas, sob uma claraboia fosca em crepúsculo eterno. Não há onde se esconder. Não encare as janelas.',
    available: true,
  },
];

const MAIN_ITEMS = [
  {
    id: 'explore',
    label: 'MODO EXPLORAÇÃO',
    desc: 'Modo história contínuo. Comece no Level 0 e sobreviva às transições naturais entre os níveis sem cortes.',
  },
  {
    id: 'select',
    label: 'ESCOLHER LEVEL',
    desc: 'Selecione e explore livremente qualquer nível disponível.',
  },
] as const;

const h = (tag: string, cls = '', html = ''): HTMLElement => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html) e.innerHTML = html;
  return e;
};

/**
 * Menu principal estilo OSD de videocassete/CRT. Não sabe nada do jogo: só emite eventos.
 * O fundo é a própria cena 3D renderizada pelo jogo (câmera de segurança ao vivo).
 */
export class Menu {
  onHover?: () => void;
  onSelect?: () => void;
  onBack?: () => void;
  onExplore?: () => void;
  onStartLevel?: (level: LevelId) => void;
  /** Uma fita foi destacada: o jogo troca o "sinal" da câmera de fundo. */
  onPreview?: (level: LevelId) => void;

  private readonly root = h('div', 'menu');
  private readonly main = h('div', 'menu-main');
  private readonly tapesView = h('div', 'menu-tapes');
  private readonly mainButtons: HTMLButtonElement[] = [];
  private readonly descEl = h('div', 'menu-desc');
  private readonly tapeRows: HTMLButtonElement[] = [];
  private readonly preview = document.createElement('canvas');
  private readonly previewCtx: CanvasRenderingContext2D | null;
  private readonly monitorLabel = h('div', 'monitor-label');
  private readonly monitorNoSignal = h('div', 'monitor-nosignal', 'SEM SINAL');
  private readonly info = h('div', 'tape-info');
  private readonly startBtn = h('button', 'menu-btn action', '► INICIAR GRAVAÇÃO') as HTMLButtonElement;
  private readonly backBtn = h('button', 'menu-btn action secondary', 'VOLTAR') as HTMLButtonElement;
  private mainIndex = 0;
  private tapeIndex = 0;
  private view: 'main' | 'tapes' | 'hidden' = 'hidden';

  constructor() {
    // ---- tela principal
    const title = h('div', 'menu-title', '<span>LIFE</span><span>LIMINAL</span><span>SPACES</span>');
    const status = h('div', 'menu-status', '<span class="rec-dot"></span>REC &nbsp;&nbsp;<span class="dim">PLAY ►</span>');
    const list = h('div', 'menu-list');
    MAIN_ITEMS.forEach((item, i) => {
      const b = h('button', 'menu-btn big', `<span class="cursor">►</span>${item.label}`) as HTMLButtonElement;
      b.addEventListener('mouseenter', () => this.focusMain(i, true));
      b.addEventListener('click', () => this.activateMain(i));
      this.mainButtons.push(b);
      list.append(b);
    });
    // versão desktop (.exe): sair do jogo pelo menu (Alt+F4 também funciona)
    if (window.desktop) {
      const quit = h('button', 'menu-btn big', '<span class="cursor">►</span>SAIR DO JOGO') as HTMLButtonElement;
      quit.addEventListener('click', () => window.desktop?.quit());
      list.append(quit);
    }
    this.main.append(title, status, list, this.descEl);

    // ---- arquivo de fitas
    const header = h('div', 'tapes-header', 'ARQUIVO DE FITAS <span class="dim">— REGISTROS CATALOGADOS</span>');
    const rows = h('div', 'tape-list');
    TAPES.forEach((t, i) => {
      const r = h(
        'button',
        `tape-row${t.available ? '' : ' broken'}`,
        `<span class="tape-label">${t.code}</span><span class="tape-name">${t.name}</span>${t.available ? '' : '<span class="tape-flag">DANIFICADA</span>'}`,
      ) as HTMLButtonElement;
      r.addEventListener('mouseenter', () => this.focusTape(i, true));
      r.addEventListener('click', () => this.focusTape(i, true));
      r.addEventListener('dblclick', () => this.startSelected());
      this.tapeRows.push(r);
      rows.append(r);
    });
    const monitor = h('div', 'monitor');
    this.preview.width = 320;
    this.preview.height = 240;
    this.previewCtx = this.preview.getContext('2d');
    monitor.append(this.preview, this.monitorLabel, this.monitorNoSignal);
    const buttons = h('div', 'tape-buttons');
    this.startBtn.addEventListener('mouseenter', () => this.onHover?.());
    this.backBtn.addEventListener('mouseenter', () => this.onHover?.());
    this.startBtn.addEventListener('click', () => this.startSelected());
    this.backBtn.addEventListener('click', () => this.back());
    buttons.append(this.startBtn, this.backBtn);
    const side = h('div', 'tape-side');
    side.append(monitor, this.info, buttons);
    const body = h('div', 'tapes-body');
    body.append(rows, side);
    this.tapesView.append(header, body);

    this.root.append(this.main, this.tapesView);
    document.getElementById('hud')?.append(this.root);
    window.addEventListener('keydown', (e) => this.key(e));
    this.focusMain(0, false);
    this.focusTape(0, false);
  }

  show(): void {
    this.setView('main');
  }

  hide(): void {
    this.setView('hidden');
  }

  /**
   * Copia o quadro recém-renderizado para o monitor de prévia (chamar logo após renderizar).
   * Fitas indisponíveis mostram só o aviso "SEM SINAL" (CSS).
   */
  drawPreview(source: HTMLCanvasElement): void {
    if (this.view !== 'tapes' || !this.previewCtx) return;
    const ctx = this.previewCtx;
    const tape = TAPES[this.tapeIndex];
    const { width: w, height: hh } = this.preview;
    if (!tape?.available) return;
    // recorta o centro 4:3 do quadro widescreen (cópia GPU→canvas, sem acesso a pixels pela CPU)
    const sw = Math.min(source.width, (source.height * 4) / 3);
    const sx = (source.width - sw) / 2;
    ctx.drawImage(source, sx, 0, sw, source.height, 0, 0, w, hh);
  }

  private setView(v: 'main' | 'tapes' | 'hidden'): void {
    this.view = v;
    this.root.classList.toggle('show', v !== 'hidden');
    this.main.classList.toggle('show', v === 'main');
    this.tapesView.classList.toggle('show', v === 'tapes');
  }

  private focusMain(i: number, sound: boolean): void {
    if (i !== this.mainIndex && sound) this.onHover?.();
    this.mainIndex = i;
    this.mainButtons.forEach((b, k) => b.classList.toggle('selected', k === i));
    this.descEl.textContent = MAIN_ITEMS[i]?.desc ?? '';
    this.descEl.classList.remove('typing');
    void this.descEl.offsetWidth; // reinicia a animação de "digitação"
    this.descEl.classList.add('typing');
  }

  private activateMain(i: number): void {
    this.onSelect?.();
    const item = MAIN_ITEMS[i];
    if (!item) return;
    if (item.id === 'explore') this.onExplore?.();
    else {
      this.setView('tapes');
      this.focusTape(this.tapeIndex, false, true);
    }
  }

  private focusTape(i: number, sound: boolean, force = false): void {
    if (i === this.tapeIndex && !force) return;
    if (sound) this.onHover?.();
    this.tapeIndex = i;
    const t = TAPES[i];
    if (!t) return;
    this.tapeRows.forEach((r, k) => r.classList.toggle('selected', k === i));
    this.monitorLabel.innerHTML = t.available ? `${t.cam} <span class="rec-dot"></span>AO VIVO` : t.cam;
    this.monitorNoSignal.style.display = t.available ? 'none' : '';
    this.info.innerHTML = `<div class="tape-title">${t.code} — ${t.name}</div><div>${t.classLine}</div><div class="dim">${t.tags}</div><div class="tape-note">${t.note}</div>`;
    this.startBtn.disabled = !t.available;
    this.startBtn.innerHTML = t.available ? '► INICIAR GRAVAÇÃO' : 'INDISPONÍVEL';
    this.onPreview?.(t.level);
  }

  private startSelected(): void {
    const t = TAPES[this.tapeIndex];
    if (!t?.available) return;
    this.onSelect?.();
    this.onStartLevel?.(t.level);
  }

  private back(): void {
    this.onBack?.();
    this.setView('main');
  }

  private key(e: KeyboardEvent): void {
    if (this.view === 'hidden') return;
    const up = e.code === 'ArrowUp' || e.code === 'KeyW';
    const down = e.code === 'ArrowDown' || e.code === 'KeyS';
    const enter = e.code === 'Enter' || e.code === 'Space';
    const esc = e.code === 'Escape' || e.code === 'Backspace';
    if (this.view === 'main') {
      if (up || down) this.focusMain((this.mainIndex + (down ? 1 : MAIN_ITEMS.length - 1)) % MAIN_ITEMS.length, true);
      else if (enter) this.activateMain(this.mainIndex);
    } else {
      if (up || down) this.focusTape((this.tapeIndex + (down ? 1 : TAPES.length - 1)) % TAPES.length, true);
      else if (enter) this.startSelected();
      else if (esc) this.back();
    }
    if (up || down || enter || esc) e.preventDefault();
  }
}
