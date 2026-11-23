/** Teclado + mouse com pointer lock. */
export class Input {
  private readonly keys = new Set<string>();
  private readonly controller = new AbortController();

  constructor(
    private readonly dom: HTMLElement,
    onLook: (dx: number, dy: number) => void,
  ) {
    const signal = this.controller.signal;
    window.addEventListener('keydown', (e) => this.keys.add(e.code), { signal });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code), { signal });
    window.addEventListener('blur', () => this.keys.clear(), { signal });
    dom.addEventListener('click', () => void dom.requestPointerLock(), { signal });
    // botões do mouse viram "teclas" Mouse0/Mouse2 (botão direito = olhar para trás)
    window.addEventListener('mousedown', (e) => this.keys.add(`Mouse${e.button}`), { signal });
    window.addEventListener('mouseup', (e) => this.keys.delete(`Mouse${e.button}`), { signal });
    window.addEventListener('contextmenu', (e) => {
      if (document.pointerLockElement === dom) e.preventDefault();
    }, { signal });
    document.addEventListener(
      'mousemove',
      (e) => {
        if (document.pointerLockElement === dom) onLook(e.movementX, e.movementY);
      },
      { signal },
    );
  }

  get locked(): boolean {
    return document.pointerLockElement === this.dom;
  }

  down(code: string): boolean {
    return this.keys.has(code);
  }

  dispose(): void {
    this.controller.abort();
  }
}
