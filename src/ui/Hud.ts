import type { LevelId } from '@/core/config';

/** Classificação mostrada ao entrar em cada nível. */
export interface LevelCard {
  title: string;
  lines: string[];
}

export const LEVEL_CARDS: Record<LevelId, LevelCard> = {
  188: {
    title: 'LEVEL 188 - THE COURTYARD OF WINDOWS',
    lines: ['DIFICULDADE DE SOBREVIVÊNCIA: CLASSE 4', '(Inseguro / Não-Seguro / Alta Contagem de Entidades)'],
  },
  94: {
    title: 'LEVEL 94 - MOTION',
    lines: ['DIFICULDADE DE SOBREVIVÊNCIA: CLASSE 4', '(Classe 1 durante o dia / Inseguro à noite — Alta Contagem de Entidades)'],
  },
  37: {
    title: 'LEVEL 37 - SUBLIMITY',
    lines: ['DIFICULDADE DE SOBREVIVÊNCIA: CLASSE 1', '(Seguro / Seguro contra Entidades / Presença Mínima de Entidades)'],
  },
  '!': {
    title: 'LEVEL ! - CORRA PELA SUA VIDA!',
    lines: ['DIFICULDADE DE SOBREVIVÊNCIA: CLASSE 5', '(Inseguro / Não Garantido / Infestação Extrema de Entidades)'],
  },
  0: {
    title: 'LEVEL 0 - THE LOBBY',
    lines: ['DIFICULDADE DE SOBREVIVÊNCIA: CLASSE 1', '(Seguro / Estável / Sem Entidades)'],
  },
  1: {
    title: 'LEVEL 1 - ZONA HABITÁVEL',
    lines: ['DIFICULDADE DE SOBREVIVÊNCIA: CLASSE 2', '(Seguro / Estável / Contagem Mínima de Entidades)'],
  },
  2: {
    title: 'LEVEL 2 - SONHOS DE TUBULAÇÃO',
    lines: ['DIFICULDADE DE SOBREVIVÊNCIA: CLASSE 2', '(Inseguro / Não Garantido / Contagem Baixa a Moderada de Entidades)'],
  },
};

const MONTHS = ['JAN', 'FEV', 'MAR', 'ABR', 'MAI', 'JUN', 'JUL', 'AGO', 'SET', 'OUT', 'NOV', 'DEZ'];

const el = (cls: string, html = ''): HTMLDivElement => {
  const d = document.createElement('div');
  d.className = cls;
  d.innerHTML = html;
  return d;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** OSD de filmadora + telas de boot/cartão/pausa/sem sinal, tudo em DOM. */
export class Hud {
  private readonly root: HTMLElement;
  private readonly tl = el('osd tl');
  private readonly tr = el('osd tr');
  private readonly bl = el('osd bl');
  private readonly br = el('osd br');
  private readonly promptEl = el('prompt');
  private readonly toastEl = el('toast');
  private readonly hurtEl = el('hurt');
  private readonly boot = el('screen');
  private readonly card = el('screen');
  private readonly pause = el('screen overlay');
  private readonly dead = el('screen blue');
  private toastTimer = 0;
  /** Botão "menu principal" da tela de pausa. */
  readonly pauseMenuButton = document.createElement('button');
  /** Só na versão desktop (.exe): fecha o jogo. */
  readonly pauseQuitButton = document.createElement('button');
  /** Data/hora "gravada" na fita: começa numa madrugada de 1996. */
  private readonly tapeStart: Date;
  onTypeTick?: () => void;

  constructor() {
    const root = document.getElementById('hud');
    if (!root) throw new Error('#hud não encontrado');
    this.root = root;
    root.querySelector('#loading')?.remove();
    const now = new Date();
    this.tapeStart = new Date(1996, now.getMonth(), now.getDate(), 2, 47, 13);

    this.boot.innerHTML = `
      <div class="boot-title">▶ PLAY</div>
      <div class="terminal">FITA: LIFE_LIMINAL_SPACES.VHS<br><span class="blink">CLIQUE PARA REPRODUZIR</span></div>
      <div class="boot-controls">
        WASD — ANDAR &nbsp; SHIFT — CORRER &nbsp; MOUSE — OLHAR<br>
        F — LANTERNA &nbsp; E — ABRIR CAIXA &nbsp; Q — BEBER ÁGUA DE AMÊNDOA<br>
        NA ÁGUA: ESPAÇO — SUBIR / SAIR &nbsp; X — MERGULHAR<br>
        USE FONES DE OUVIDO.
      </div>`;
    this.pause.innerHTML = `<div class="boot-title">❚❚ PAUSE</div><div class="terminal blink">CLIQUE PARA CONTINUAR</div>`;
    this.pauseMenuButton.className = 'menu-btn action pause-menu-btn';
    this.pauseMenuButton.textContent = '■ MENU PRINCIPAL';
    this.pause.append(this.pauseMenuButton);
    if (window.desktop) {
      this.pauseQuitButton.className = 'menu-btn action secondary pause-menu-btn';
      this.pauseQuitButton.textContent = '✕ SAIR DO JOGO';
      this.pause.append(this.pauseQuitButton);
    }
    this.dead.innerHTML = `<div class="boot-title">SEM SINAL</div><div class="terminal">FIM DA GRAVAÇÃO<br><br><span class="blink">CLIQUE PARA REBOBINAR</span></div>`;
    this.root.append(this.hurtEl, this.tl, this.tr, this.bl, this.br, this.promptEl, this.toastEl, this.card, this.pause, this.dead, this.boot);
    this.setOsdVisible(false);
  }

  showBoot(show: boolean): void {
    this.boot.classList.toggle('show', show);
    if (!show) this.boot.style.transition = 'opacity 0.3s';
  }

  showPause(show: boolean): void {
    this.pause.classList.toggle('show', show);
  }

  /** Tela final (vitória no Level !). */
  showEnd(title: string, sub: string): void {
    this.dead.innerHTML = `<div class="boot-title">${title}</div><div class="terminal">${sub}<br><br><span class="blink">CLIQUE PARA REBOBINAR</span></div>`;
    this.showDead();
  }

  /** Tremor do OSD (corrida desesperada no Level !). */
  setShake(amount: number): void {
    this.root.classList.toggle('shaky', amount > 0.25);
    this.root.classList.toggle('shaky-hard', amount > 0.7);
  }

  showDead(): void {
    this.setOsdVisible(false);
    this.dead.style.transition = 'none';
    this.dead.classList.add('show');
  }

  setOsdVisible(v: boolean): void {
    for (const e of [this.tl, this.tr, this.bl, this.br]) e.style.display = v ? '' : 'none';
  }

  /**
   * Cartão de classificação digitado como terminal.
   * `opaque` = tela preta (início do jogo); senão sobreposto à gravação (entrada no Level 1).
   */
  async showLevelCard(c: LevelCard, opaque: boolean, holdMs = 3800, alert = false): Promise<void> {
    const card = this.card;
    card.className = (opaque ? 'screen' : 'screen overlay') + (alert ? ' alert' : '');
    card.style.transition = 'none';
    card.innerHTML = `<div class="terminal"></div>`;
    const term = card.firstElementChild as HTMLElement;
    card.classList.add('show');
    const header = '> CONSULTANDO ARQUIVO M.E.G. ...\n\n';
    const text = `${c.title}\n\n${c.lines.join('\n')}`;
    let shownHeader = '';
    for (const ch of header) {
      shownHeader += ch;
      term.innerHTML = `<span class="dim">${shownHeader}</span><span class="cursor"></span>`;
      await sleep(18);
    }
    await sleep(450);
    let shown = '';
    for (const ch of text) {
      shown += ch;
      term.innerHTML = `<span class="dim">${shownHeader}</span>${escapeHtml(shown)}<span class="cursor"></span>`;
      if (ch.trim()) this.onTypeTick?.();
      await sleep(ch === '\n' ? 220 : 34);
    }
    await sleep(holdMs);
    card.style.transition = 'opacity 1.6s';
    card.classList.remove('show');
    await sleep(1600);
  }

  update(state: {
    elapsed: number;
    playing: boolean;
    battery: number;
    flashlightOn: boolean;
    water: number;
    health: number;
    /** No menu: rótulo da câmera de segurança no lugar do REC/lanterna. */
    camLabel?: string | undefined;
    /** Linha extra embaixo à esquerda (distância no Level !). */
    extra?: string | undefined;
  }): void {
    const t = new Date(this.tapeStart.getTime() + state.elapsed * 1000);
    const h24 = t.getHours();
    const ampm = h24 < 12 ? 'AM' : 'PM';
    const h12 = h24 % 12 || 12;
    const pad = (n: number) => String(n).padStart(2, '0');
    const counter = Math.floor(state.elapsed);

    if (state.camLabel) {
      this.tl.innerHTML = `<span class="small">${state.camLabel}</span>`;
      this.tr.innerHTML = `<span class="small"><span class="rec-dot"></span>AO VIVO</span>`;
    } else {
      this.tl.innerHTML = state.playing ? `<span class="rec-dot"></span>REC<br><span class="small">SP</span>` : `PLAY ▶`;
      const cells = Math.ceil(state.battery * 4);
      const batt = [0, 1, 2, 3].map((i) => `<i class="${i < cells ? '' : 'off'}"></i>`).join('');
      this.tr.innerHTML = `<span class="small">LANTERNA ${state.flashlightOn ? 'ON' : 'OFF'}</span><span class="battery ${state.battery < 0.2 ? 'low' : ''}">${batt}</span>`;
    }
    this.bl.innerHTML =
      `<span class="small">${state.extra ? `${state.extra}<br>` : ''}${state.water > 0 ? `ÁGUA DE AMÊNDOA ×${state.water} [Q]<br>` : ''}</span>` +
      `${Math.floor(counter / 3600)}:${pad(Math.floor(counter / 60) % 60)}:${pad(counter % 60)}`;
    this.br.innerHTML = `${MONTHS[t.getMonth()]}. ${pad(t.getDate())} ${t.getFullYear()}<br>${ampm} ${h12}:${pad(t.getMinutes())}:${pad(t.getSeconds())}`;
    this.hurtEl.style.opacity = String(Math.max(0, (60 - state.health) / 60) * 0.8);
  }

  prompt(text: string | null): void {
    if (text) this.promptEl.textContent = text;
    this.promptEl.classList.toggle('show', !!text);
  }

  toast(text: string): void {
    this.toastEl.textContent = text;
    this.toastEl.classList.add('show');
    clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => this.toastEl.classList.remove('show'), 2200);
  }
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
