import * as THREE from 'three';

/**
 * Materiais do Level 188 ("The Courtyard of Windows"): concreto úmido, fachada brutalista,
 * corredores de hotel decadente e — o principal — as centenas de janelas, todas num único
 * atlas desenhado em canvas (uma draw call para a fachada inteira).
 */

function canvas(w: number, h: number, draw: (c: CanvasRenderingContext2D) => void, srgb = true): THREE.CanvasTexture {
  const el = document.createElement('canvas');
  el.width = w;
  el.height = h;
  const c = el.getContext('2d');
  if (!c) throw new Error('canvas 2D indisponível');
  draw(c);
  const t = new THREE.CanvasTexture(el);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

/** Tipos de janela no atlas (uma célula de 256 px cada). */
export const WINDOW_TYPES = {
  curtain: 0,
  blinds: 1,
  dirty: 2,
  dark: 3,
  bare: 4,
} as const;
export const WINDOW_ATLAS_CELLS = 5;
const CELL = 256;

function frame(c: CanvasRenderingContext2D, x: number, mullion: boolean): void {
  c.strokeStyle = '#0c0d0e';
  c.lineWidth = 18;
  c.strokeRect(x + 9, 9, CELL - 18, CELL - 18);
  if (mullion) {
    c.lineWidth = 8;
    c.beginPath();
    c.moveTo(x + CELL / 2, 0);
    c.lineTo(x + CELL / 2, CELL);
    c.stroke();
  }
}

function smudges(c: CanvasRenderingContext2D, x: number, n: number, color: string): void {
  for (let i = 0; i < n; i++) {
    const cx = x + 20 + Math.random() * (CELL - 40);
    const cy = 20 + Math.random() * (CELL - 40);
    const r = 8 + Math.random() * 40;
    const g = c.createRadialGradient(cx, cy, 0, cx, cy, r);
    g.addColorStop(0, color);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    c.fillStyle = g;
    c.fillRect(cx - r, cy - r, r * 2, r * 2);
  }
}

function windowAtlas(): THREE.CanvasTexture {
  return canvas(CELL * WINDOW_ATLAS_CELLS, CELL, (c) => {
    // 0: cortinas fechadas iluminadas por trás (amarelo doentio)
    let x = 0;
    const cg = c.createLinearGradient(0, 0, 0, CELL);
    cg.addColorStop(0, '#8a7448');
    cg.addColorStop(1, '#5c4a2c');
    c.fillStyle = cg;
    c.fillRect(x, 0, CELL, CELL);
    for (let k = 0; k < 14; k++) {
      c.fillStyle = `rgba(0,0,0,${0.12 + Math.random() * 0.18})`;
      c.fillRect(x + k * 19 + Math.random() * 4, 0, 6 + Math.random() * 6, CELL);
    }
    c.fillStyle = 'rgba(0,0,0,0.35)';
    c.fillRect(x + CELL / 2 - 3, 0, 6, CELL);
    frame(c, x, false);

    // 1: persianas tortas
    x = CELL;
    c.fillStyle = '#b8b39a';
    c.fillRect(x, 0, CELL, CELL);
    for (let y = 14; y < CELL - 10; y += 13) {
      const tilt = y > 120 && y < 190 ? (y - 120) * 0.35 : 0;
      c.fillStyle = `rgba(30,28,22,${0.45 + Math.random() * 0.2})`;
      c.beginPath();
      c.moveTo(x, y);
      c.lineTo(x + CELL, y + tilt);
      c.lineTo(x + CELL, y + tilt + 5);
      c.lineTo(x, y + 5);
      c.fill();
    }
    // um vão onde a persiana caiu: escuro lá dentro
    c.fillStyle = 'rgba(10,10,10,0.8)';
    c.fillRect(x + 150, 190, 90, 50);
    frame(c, x, false);

    // 2: vidro sujo, quarto mal iluminado lá dentro
    x = CELL * 2;
    c.fillStyle = '#2c3a44';
    c.fillRect(x, 0, CELL, CELL);
    smudges(c, x, 18, 'rgba(120,130,120,0.35)');
    smudges(c, x, 10, 'rgba(10,12,10,0.6)');
    for (let k = 0; k < 6; k++) {
      c.strokeStyle = 'rgba(160,170,160,0.25)';
      c.lineWidth = 2;
      c.beginPath();
      const sx = x + Math.random() * CELL;
      c.moveTo(sx, 0);
      c.lineTo(sx + (Math.random() - 0.5) * 30, CELL);
      c.stroke();
    }
    frame(c, x, true);

    // 3: apagada (reflete um pouco da claraboia)
    x = CELL * 3;
    const dg = c.createLinearGradient(x, 0, x + CELL, CELL);
    dg.addColorStop(0, '#1a2330');
    dg.addColorStop(0.5, '#07090c');
    dg.addColorStop(1, '#0d1218');
    c.fillStyle = dg;
    c.fillRect(x, 0, CELL, CELL);
    frame(c, x, true);

    // 4: quarto nu, fluorescente esverdeada
    x = CELL * 4;
    c.fillStyle = '#a9b89a';
    c.fillRect(x, 0, CELL, CELL);
    c.fillStyle = 'rgba(30,34,28,0.75)';
    c.fillRect(x, 170, CELL, 86);
    c.fillRect(x + 40, 110, 70, 70);
    smudges(c, x, 6, 'rgba(40,40,30,0.4)');
    frame(c, x, true);
  });
}

/** Silhueta humanoide negra e alongada, olhos brancos fixos. */
function silhouetteTexture(): THREE.CanvasTexture {
  return canvas(128, 256, (c) => {
    c.fillStyle = '#000';
    c.beginPath();
    c.ellipse(64, 46, 17, 24, 0, 0, Math.PI * 2);
    c.fill();
    c.beginPath();
    c.moveTo(40, 72);
    c.quadraticCurveTo(64, 62, 88, 72);
    c.lineTo(96, 200);
    c.lineTo(84, 256);
    c.lineTo(44, 256);
    c.lineTo(32, 200);
    c.closePath();
    c.fill();
    // braços longos demais, até abaixo dos joelhos
    c.lineWidth = 9;
    c.strokeStyle = '#000';
    c.lineCap = 'round';
    c.beginPath();
    c.moveTo(42, 80);
    c.lineTo(22, 240);
    c.moveTo(86, 80);
    c.lineTo(108, 236);
    c.stroke();
    for (const ex of [56, 72]) {
      const g = c.createRadialGradient(ex, 42, 0, ex, 42, 7);
      g.addColorStop(0, '#ffffff');
      g.addColorStop(0.55, '#f4f4f4');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      c.fillStyle = g;
      c.fillRect(ex - 7, 35, 14, 14);
    }
  });
}

/** Rosto pálido e distorcido amassado contra o vidro, com as mãos espalmadas. */
function faceTexture(): THREE.CanvasTexture {
  return canvas(256, 256, (c) => {
    const skin = c.createRadialGradient(128, 120, 10, 128, 120, 100);
    skin.addColorStop(0, '#d8d4c8');
    skin.addColorStop(0.7, '#a8a498');
    skin.addColorStop(1, 'rgba(120,118,110,0)');
    c.fillStyle = skin;
    c.beginPath();
    c.ellipse(128, 124, 74, 96, 0.06, 0, Math.PI * 2);
    c.fill();
    // achatado no vidro: manchas mais claras onde encosta
    c.fillStyle = 'rgba(240,238,230,0.6)';
    c.beginPath();
    c.ellipse(128, 150, 30, 20, 0, 0, Math.PI * 2);
    c.fill();
    // olhos fundos e desalinhados
    c.fillStyle = '#100c0a';
    c.beginPath();
    c.ellipse(98, 104, 16, 11, -0.2, 0, Math.PI * 2);
    c.ellipse(160, 112, 14, 13, 0.25, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = '#f0f0e8';
    c.fillRect(96, 102, 4, 4);
    c.fillRect(158, 110, 4, 4);
    // boca aberta, esticada
    c.fillStyle = '#1a0d0b';
    c.beginPath();
    c.ellipse(130, 182, 30, 14, 0.08, 0, Math.PI * 2);
    c.fill();
    // mãos espalmadas no vidro
    c.fillStyle = 'rgba(200,196,186,0.9)';
    for (const [hx, hy] of [
      [30, 120],
      [226, 132],
    ] as const) {
      c.beginPath();
      c.ellipse(hx, hy, 20, 26, 0, 0, Math.PI * 2);
      c.fill();
      for (let f = 0; f < 4; f++) {
        c.beginPath();
        c.ellipse(hx - 15 + f * 10, hy - 40, 4, 16, (f - 1.5) * 0.15, 0, Math.PI * 2);
        c.fill();
      }
    }
  });
}

/** Janela estilhaçada: buraco escuro com pontas de vidro nas bordas. */
function brokenTexture(): THREE.CanvasTexture {
  return canvas(256, 256, (c) => {
    c.fillStyle = '#030304';
    c.beginPath();
    const n = 22;
    for (let i = 0; i <= n; i++) {
      const a = (i / n) * Math.PI * 2;
      const r = 70 + Math.random() * 55;
      const x = 128 + Math.cos(a) * r;
      const y = 128 + Math.sin(a) * r;
      if (i === 0) c.moveTo(x, y);
      else c.lineTo(x, y);
    }
    c.closePath();
    c.fill();
    c.strokeStyle = 'rgba(200,215,225,0.55)';
    c.lineWidth = 2;
    for (let i = 0; i < 12; i++) {
      const a = Math.random() * Math.PI * 2;
      c.beginPath();
      c.moveTo(128 + Math.cos(a) * 80, 128 + Math.sin(a) * 80);
      c.lineTo(128 + Math.cos(a) * 128, 128 + Math.sin(a) * 128);
      c.stroke();
    }
  });
}

/** Painéis foscos da claraboia com a grade metálica. */
function skylightTexture(): THREE.CanvasTexture {
  const t = canvas(256, 256, (c) => {
    const g = c.createRadialGradient(128, 128, 10, 128, 128, 180);
    g.addColorStop(0, '#dfe9f2');
    g.addColorStop(1, '#9fb0c2');
    c.fillStyle = g;
    c.fillRect(0, 0, 256, 256);
    smudges(c, 0, 10, 'rgba(60,70,80,0.25)');
    c.strokeStyle = '#2b3036';
    c.lineWidth = 14;
    c.strokeRect(0, 0, 256, 256);
    c.lineWidth = 6;
    c.beginPath();
    c.moveTo(128, 0);
    c.lineTo(128, 256);
    c.moveTo(0, 128);
    c.lineTo(256, 128);
    c.stroke();
  });
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

const noFogBasic = (color: THREE.Color, map?: THREE.Texture): THREE.MeshBasicMaterial =>
  new THREE.MeshBasicMaterial({ color, fog: false, ...(map ? { map } : {}) });

/** A fachada de janelas inteira: atlas + cor por vértice (algumas acesas, outras quase apagadas). */
export const WINDOWS = new THREE.MeshBasicMaterial({ map: windowAtlas(), vertexColors: true });
export const WATCHER_SILHOUETTE = new THREE.MeshBasicMaterial({ map: silhouetteTexture(), transparent: true, alphaTest: 0.35, depthWrite: true });
export const WATCHER_FACE = new THREE.MeshBasicMaterial({ map: faceTexture(), transparent: true, alphaTest: 0.25, depthWrite: true });
export const BROKEN_WINDOW = new THREE.MeshBasicMaterial({ map: brokenTexture(), transparent: true, alphaTest: 0.3 });
/** Luz anormal pulsando dentro de algumas janelas (vermelha ou branca). */
export const PULSE = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false });
export const SHARD = new THREE.MeshStandardMaterial({ color: 0xb8c8d4, roughness: 0.05, metalness: 0.6, side: THREE.DoubleSide });
export const SKYLIGHT_PANELS = noFogBasic(new THREE.Color(0.78, 0.92, 1.18), skylightTexture());
export const COURT_FIXTURE = new THREE.MeshBasicMaterial({ color: 0xffffff });
export const COURT_LEVEL_MATERIALS: readonly THREE.Material[] = [WINDOWS, WATCHER_SILHOUETTE, WATCHER_FACE, BROKEN_WINDOW, PULSE, SHARD, SKYLIGHT_PANELS, COURT_FIXTURE];

/** Materiais do Level 188 que entram na biblioteca (usados pelo MeshBatch por chave). */
export function makeCourtLibraryMaterials(base: (key: string) => THREE.MeshStandardMaterial): [string, THREE.Material, number][] {
  const tinted = (key: string, color: number, roughness?: number): THREE.MeshStandardMaterial => {
    const m = base(key).clone();
    m.color.set(color);
    if (roughness !== undefined) m.roughness = roughness;
    return m;
  };
  const wet = tinted('concreteFloor', 0x7c8288, 0.38);
  const glass = new THREE.MeshStandardMaterial({ color: 0x24323e, roughness: 0.06, metalness: 0.3, transparent: true, opacity: 0.32, depthWrite: false });
  const frosted = new THREE.MeshStandardMaterial({ color: 0xd2dee8, emissive: 0x4a5c70, roughness: 0.35, transparent: true, opacity: 0.88 });
  return [
    ['cWetConcrete', wet, 2.5],
    ['cFacade', tinted('concreteWall', 0x737a80), 3],
    ['cDarkConcrete', tinted('concreteWall', 0x3c4146), 3],
    ['cHotelWall', tinted('wallpaper', 0x8f8672), 1],
    ['cCarpet', tinted('carpet', 0x6a3434), 1],
    ['cHeavyDoor', tinted('paintedMetal', 0x5a6066), 1.5],
    ['cBedding', new THREE.MeshStandardMaterial({ color: 0xa9a392, roughness: 1 }), 1],
    ['cGlass', glass, 1],
    ['cFrosted', frosted, 1],
    ['cColdLight', new THREE.MeshBasicMaterial({ color: new THREE.Color(1.7, 2.1, 2.7) }), 1],
    ['cWarmLight', new THREE.MeshBasicMaterial({ color: new THREE.Color(2.4, 1.8, 1.0) }), 1],
    ['cIndicator', new THREE.MeshBasicMaterial({ color: new THREE.Color(2.6, 1.1, 0.25) }), 1],
    ['cCourtView', new THREE.MeshBasicMaterial({ map: courtViewTexture(), color: new THREE.Color(1.25, 1.25, 1.3) }), 1],
  ];
}

/** O que se vê pela janela do quarto de hotel dentro da casa do Level 94: a fachada em frente, no crepúsculo. */
function courtViewTexture(): THREE.CanvasTexture {
  const t = canvas(512, 384, (c) => {
    const sky = c.createLinearGradient(0, 0, 0, 384);
    sky.addColorStop(0, '#93a7bd');
    sky.addColorStop(0.25, '#2a3442');
    sky.addColorStop(1, '#131920');
    c.fillStyle = sky;
    c.fillRect(0, 0, 512, 384);
    // fachada do outro lado do pátio: grade de janelas, algumas acesas, uma silhueta
    c.fillStyle = '#1f262e';
    c.fillRect(0, 40, 512, 344);
    for (let y = 52; y < 384; y += 34) {
      c.fillStyle = '#171c22';
      c.fillRect(0, y - 6, 512, 4);
      for (let x = 10; x < 512; x += 30) {
        const r = Math.random();
        c.fillStyle = r < 0.45 ? '#0b0e12' : r < 0.7 ? '#8a7448' : r < 0.85 ? '#a9b89a' : '#3a4a56';
        c.fillRect(x, y, 18, 22);
      }
    }
    c.fillStyle = '#000';
    c.fillRect(250, 188, 18, 22);
    c.fillStyle = '#fff';
    c.fillRect(255, 192, 2, 2);
    c.fillRect(261, 192, 2, 2);
    // reflexo no vidro e a moldura
    c.fillStyle = 'rgba(200,215,230,0.06)';
    c.beginPath();
    c.moveTo(0, 0);
    c.lineTo(180, 0);
    c.lineTo(60, 384);
    c.lineTo(0, 384);
    c.fill();
    c.strokeStyle = '#d8d4c8';
    c.lineWidth = 14;
    c.strokeRect(7, 7, 498, 370);
    c.lineWidth = 8;
    c.beginPath();
    c.moveTo(256, 0);
    c.lineTo(256, 384);
    c.stroke();
  });
  return t;
}

/** Env map do pátio (para as poças refletirem as janelas acesas e a claraboia). */
export function makeCourtyardEnv(renderer: THREE.WebGLRenderer): THREE.Texture {
  const scene = new THREE.Scene();
  const room = new THREE.Mesh(new THREE.BoxGeometry(40, 50, 60), new THREE.MeshBasicMaterial({ color: 0x0b0e12, side: THREE.BackSide }));
  room.position.y = 22;
  scene.add(room);
  const sky = new THREE.Mesh(new THREE.PlaneGeometry(38, 58), new THREE.MeshBasicMaterial({ color: new THREE.Color(1.4, 1.6, 1.9) }));
  sky.rotation.x = Math.PI / 2;
  sky.position.y = 46.5;
  scene.add(sky);
  const lit = [new THREE.Color(2.2, 1.7, 0.9), new THREE.Color(1.4, 1.6, 1.2), new THREE.Color(0.5, 0.6, 0.7)];
  const geo = new THREE.PlaneGeometry(1.4, 1.5);
  const mats = lit.map((c) => new THREE.MeshBasicMaterial({ color: c, side: THREE.DoubleSide }));
  for (let y = 4; y < 46; y += 3.2) {
    for (let k = -18; k <= 18; k += 3) {
      for (const side of [-1, 1]) {
        if (Math.random() < 0.55) continue;
        const m = new THREE.Mesh(geo, mats[Math.floor(Math.random() * mats.length)]);
        m.position.set(k * 1.5 * 0.6, y, side * 29.8);
        scene.add(m);
        if (Math.abs(k) < 13 && Math.random() < 0.5) {
          const m2 = new THREE.Mesh(geo, m.material);
          m2.rotation.y = Math.PI / 2;
          m2.position.set(side * 19.8, y, k * 1.5);
          scene.add(m2);
        }
      }
    }
  }
  const pmrem = new THREE.PMREMGenerator(renderer);
  const env = pmrem.fromScene(scene, 0.03).texture;
  pmrem.dispose();
  room.geometry.dispose();
  geo.dispose();
  return env;
}
