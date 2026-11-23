import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/**
 * Modelos procedurais das entidades (primitivas + deformação), pensados para ler bem
 * através do grão VHS: silhuetas fortes, pouco detalhe fino.
 */

export interface Limb {
  /** Pivô no ombro/quadril. */
  upper: THREE.Group;
  /** Pivô no cotovelo/joelho. */
  lower: THREE.Group;
}

export interface HumanoidRig {
  root: THREE.Group;
  hips: THREE.Group;
  spine: THREE.Group;
  head: THREE.Group;
  armL: Limb;
  armR: Limb;
  legL: Limb;
  legR: Limb;
}

/** Desloca vértices com ruído para pele flácida/irregular. */
function sag(geo: THREE.BufferGeometry, amount: number, seed: number): THREE.BufferGeometry {
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const n = Math.sin(x * 9 + seed) * Math.cos(y * 7 + seed * 2) * Math.sin(z * 8 + seed * 3);
    // pele "escorrendo": mais deformação para baixo
    pos.setXYZ(i, x * (1 + n * amount), y - Math.abs(n) * amount * 0.6, z * (1 + n * amount));
  }
  geo.computeVertexNormals();
  return geo;
}

function limb(
  upperLen: number,
  lowerLen: number,
  r: number,
  matUpper: THREE.Material,
  matLower: THREE.Material,
  sagAmount = 0,
): Limb {
  const upper = new THREE.Group();
  const lower = new THREE.Group();
  const ug = sag(new THREE.CapsuleGeometry(r, upperLen - r * 2, 4, 8), sagAmount, upperLen * 10);
  ug.translate(0, -upperLen / 2, 0);
  const lg = sag(new THREE.CapsuleGeometry(r * 0.85, lowerLen - r * 1.7, 4, 8), sagAmount, lowerLen * 13);
  lg.translate(0, -lowerLen / 2, 0);
  upper.add(new THREE.Mesh(ug, matUpper));
  lower.position.y = -upperLen;
  lower.add(new THREE.Mesh(lg, matLower));
  upper.add(lower);
  return { upper, lower };
}

/**
 * Em cada nó, junta os filhos Mesh "folha" que usam o mesmo material numa malha só.
 * Os pivôs (grupos animados) ficam intactos, então as animações continuam iguais,
 * mas costelas/vértebras/dentes/mãos deixam de ser draw calls separados.
 */
export function mergeStaticMeshes(root: THREE.Object3D): void {
  const nodes: THREE.Object3D[] = [];
  root.traverse((n) => nodes.push(n));
  for (const node of nodes) {
    const byMaterial = new Map<THREE.Material, THREE.Mesh[]>();
    for (const c of node.children) {
      if (!(c instanceof THREE.Mesh) || c instanceof THREE.InstancedMesh || c.children.length || Array.isArray(c.material)) continue;
      const list = byMaterial.get(c.material) ?? [];
      list.push(c);
      byMaterial.set(c.material, list);
    }
    for (const [material, meshes] of byMaterial) {
      if (meshes.length < 2) continue;
      const geos = meshes.map((m) => {
        m.updateMatrix();
        const g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
        g.applyMatrix4(m.matrix);
        for (const name of Object.keys(g.attributes)) if (name !== 'position' && name !== 'normal' && name !== 'uv') g.deleteAttribute(name);
        if (!g.getAttribute('uv')) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.getAttribute('position').count * 2), 2));
        return g;
      });
      const merged = mergeGeometries(geos, false);
      geos.forEach((g) => g.dispose());
      if (!merged) continue;
      for (const m of meshes) {
        node.remove(m);
        m.geometry.dispose();
      }
      node.add(new THREE.Mesh(merged, material));
    }
  }
}

function shadowAll(o: THREE.Object3D): void {
  mergeStaticMeshes(o);
  o.traverse((c) => {
    if (c instanceof THREE.Mesh) {
      c.castShadow = true;
      c.receiveShadow = true;
    }
  });
}

/** Faceling: pessoa comum com roupas gastas e rosto completamente liso. */
export function buildFaceling(rand: () => number, child = false, coat = false): HumanoidRig {
  const shirts = [0x3b4250, 0x4a4636, 0x5a4a3c, 0x55585c, 0x2f3a33, 0x6b5e52];
  const pants = [0x2a2c30, 0x3a3630, 0x23262b, 0x47423a];
  // jaleco médico rasgado (Level !) ou roupa comum gasta
  const shirt = new THREE.MeshStandardMaterial({ color: coat ? 0xd3d0c4 : shirts[Math.floor(rand() * shirts.length)], roughness: 0.95 });
  const pant = new THREE.MeshStandardMaterial({ color: pants[Math.floor(rand() * pants.length)], roughness: 0.95 });
  const skin = new THREE.MeshStandardMaterial({ color: 0xcdb8a8, roughness: 0.5 });
  const shoe = new THREE.MeshStandardMaterial({ color: 0x151515, roughness: 0.7 });
  const scale = child ? 0.58 + rand() * 0.08 : 0.95 + rand() * 0.12;
  const rig = humanoid(
    { shoulder: 0.2, hip: 0.1, torso: 0.6, upperArm: 0.32, foreArm: 0.3, thigh: 0.45, shin: 0.45, limbR: 0.055 },
    { torso: shirt, arms: shirt, hands: skin, legs: pant, feet: shoe },
  );
  // Cabeça: ovoide liso, sem olhos, nariz ou boca — só pele esticada
  const headGeo = new THREE.SphereGeometry(0.11, 24, 18);
  headGeo.scale(1, 1.25, 1.05);
  const head = new THREE.Mesh(headGeo, skin);
  head.position.y = 0.14;
  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.05, 0.1, 10), skin);
  neck.position.y = 0.02;
  rig.head.add(head, neck);
  rig.root.scale.setScalar(scale);
  shadowAll(rig.root);
  return rig;
}

/** Skin-Stealer: alto, esguio, pele pálida e flácida mal ajustada, olhos opacos. */
export function buildSkinStealer(): HumanoidRig {
  const skin = new THREE.MeshStandardMaterial({ color: 0xc4b3a6, roughness: 0.42, metalness: 0 });
  const rig = humanoid(
    { shoulder: 0.2, hip: 0.11, torso: 0.78, upperArm: 0.48, foreArm: 0.5, thigh: 0.56, shin: 0.58, limbR: 0.05 },
    { torso: skin, arms: skin, hands: skin, legs: skin, feet: skin },
    0.18,
  );
  const headGeo = sag(new THREE.SphereGeometry(0.12, 22, 16), 0.12, 5);
  headGeo.scale(0.95, 1.35, 1.0);
  const head = new THREE.Mesh(headGeo, skin);
  head.position.y = 0.17;
  // papada/pele sobrando no pescoço
  const jowl = new THREE.Mesh(sag(new THREE.SphereGeometry(0.09, 14, 10), 0.25, 9), skin);
  jowl.position.set(0, 0.02, 0.03);
  jowl.scale.set(1.1, 0.8, 1);
  const eyeMat = new THREE.MeshStandardMaterial({ color: 0xbfc5c0, roughness: 0.9 });
  for (const s of [-1, 1]) {
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.022, 10, 8), eyeMat);
    eye.position.set(0.045 * s, 0.2, 0.1);
    head.add(eye);
  }
  const mouth = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.008, 0.01), new THREE.MeshBasicMaterial({ color: 0x1a0d0d }));
  mouth.position.set(0, 0.07, 0.115);
  head.add(mouth);
  rig.head.add(head, jowl);
  shadowAll(rig.root);
  return rig;
}

interface Proportions {
  shoulder: number;
  hip: number;
  torso: number;
  upperArm: number;
  foreArm: number;
  thigh: number;
  shin: number;
  limbR: number;
}

interface Mats {
  torso: THREE.Material;
  arms: THREE.Material;
  hands: THREE.Material;
  legs: THREE.Material;
  feet: THREE.Material;
}

function humanoid(p: Proportions, m: Mats, sagAmount = 0): HumanoidRig {
  const root = new THREE.Group();
  const hips = new THREE.Group();
  hips.position.y = p.thigh + p.shin + 0.06;
  root.add(hips);
  const pelvis = new THREE.Mesh(new THREE.BoxGeometry(p.hip * 2 + 0.12, 0.16, 0.2), m.legs);
  hips.add(pelvis);

  const spine = new THREE.Group();
  spine.position.y = 0.06;
  hips.add(spine);
  const torsoGeo = sag(new THREE.CapsuleGeometry(0.16, p.torso - 0.2, 4, 10), sagAmount, 3);
  torsoGeo.scale(1.15, 1, 0.68);
  torsoGeo.translate(0, p.torso / 2, 0);
  spine.add(new THREE.Mesh(torsoGeo, m.torso));

  const head = new THREE.Group();
  head.position.y = p.torso + 0.02;
  spine.add(head);

  const mkArm = (s: number) => {
    const a = limb(p.upperArm, p.foreArm, p.limbR, m.arms, m.arms, sagAmount);
    a.upper.position.set(s * (p.shoulder + 0.02), p.torso - 0.06, 0);
    const hand = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.13, 0.03), m.hands);
    hand.position.y = -p.foreArm - 0.03;
    a.lower.add(hand);
    spine.add(a.upper);
    return a;
  };
  const mkLeg = (s: number) => {
    const l = limb(p.thigh, p.shin, p.limbR * 1.35, m.legs, m.legs, sagAmount * 0.5);
    l.upper.position.set(s * p.hip, -0.04, 0);
    const foot = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.07, 0.24), m.feet);
    foot.position.set(0, -p.shin - 0.02, 0.06);
    l.lower.add(foot);
    hips.add(l.upper);
    return l;
  };
  return { root, hips, spine, head, armL: mkArm(-1), armR: mkArm(1), legL: mkLeg(-1), legR: mkLeg(1) };
}

export interface HoundRig {
  root: THREE.Group;
  body: THREE.Group;
  head: THREE.Group;
  legs: Limb[];
  hair: THREE.InstancedMesh;
}

/** Hound: humanoide quadrúpede esquelético, pele cinza esticada, cabelo comprido sobre o rosto. */
export function buildHound(): HoundRig {
  const skin = new THREE.MeshStandardMaterial({ color: 0x6f6c69, roughness: 0.62 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x0b0a0a, roughness: 0.9 });
  const teeth = new THREE.MeshStandardMaterial({ color: 0xe8e2cf, roughness: 0.3 });
  const root = new THREE.Group();
  const body = new THREE.Group();
  body.position.y = 0.72;
  root.add(body);

  // Tronco comprido e magro, costelas marcadas
  const torsoGeo = sag(new THREE.CapsuleGeometry(0.14, 0.75, 4, 10), 0.06, 2);
  torsoGeo.rotateX(Math.PI / 2);
  torsoGeo.scale(0.9, 0.85, 1);
  body.add(new THREE.Mesh(torsoGeo, skin));
  for (let i = 0; i < 6; i++) {
    const rib = new THREE.Mesh(new THREE.TorusGeometry(0.13, 0.012, 4, 12, Math.PI), skin);
    rib.rotation.set(0, Math.PI / 2, Math.PI);
    rib.position.set(0, -0.02, 0.25 - i * 0.07);
    body.add(rib);
  }
  // Coluna saliente
  for (let i = 0; i < 9; i++) {
    const v = new THREE.Mesh(new THREE.SphereGeometry(0.03, 6, 4), skin);
    v.position.set(0, 0.13, 0.4 - i * 0.1);
    body.add(v);
  }

  const head = new THREE.Group();
  head.position.set(0, -0.05, 0.6);
  body.add(head);
  const skull = new THREE.Mesh(new THREE.SphereGeometry(0.11, 16, 12), skin);
  skull.scale.set(0.9, 1, 1.15);
  head.add(skull);
  const mouth = new THREE.Mesh(new THREE.SphereGeometry(0.075, 12, 8, 0, Math.PI * 2, Math.PI * 0.45, Math.PI * 0.55), dark);
  mouth.position.set(0, -0.06, 0.07);
  head.add(mouth);
  for (let i = 0; i < 12; i++) {
    const a = (i / 11 - 0.5) * 2.2;
    const tooth = new THREE.Mesh(new THREE.ConeGeometry(0.008, 0.045, 4), teeth);
    tooth.position.set(Math.sin(a) * 0.065, i % 2 ? -0.045 : -0.1, 0.07 + Math.cos(a) * 0.05);
    tooth.rotation.x = i % 2 ? Math.PI : 0;
    head.add(tooth);
  }
  // Cabelo longo e emaranhado caindo sobre o rosto
  const strand = new THREE.BoxGeometry(0.012, 0.55, 0.006);
  strand.translate(0, -0.27, 0);
  const hair = new THREE.InstancedMesh(strand, new THREE.MeshStandardMaterial({ color: 0x0d0c0b, roughness: 1 }), 90);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  for (let i = 0; i < 90; i++) {
    const a = Math.random() * Math.PI * 2;
    const r = 0.08 + Math.random() * 0.04;
    e.set(0.15 + Math.random() * 0.5, 0, (Math.random() - 0.5) * 0.6);
    q.setFromEuler(e);
    const sc = 0.6 + Math.random() * 0.8;
    m.compose(new THREE.Vector3(Math.cos(a) * r, 0.06 + Math.random() * 0.04, Math.sin(a) * r * 0.9 + 0.03), q, new THREE.Vector3(1, sc, 1));
    hair.setMatrixAt(i, m);
  }
  head.add(hair);

  // Membros longos com garras; cotovelos/joelhos bem marcados
  const legs: Limb[] = [];
  const claws = new THREE.MeshStandardMaterial({ color: 0x2b2622, roughness: 0.4 });
  for (const [x, z, front] of [
    [-0.14, 0.38, true],
    [0.14, 0.38, true],
    [-0.13, -0.36, false],
    [0.13, -0.36, false],
  ] as const) {
    const l = limb(0.48, 0.52, 0.035, skin, skin);
    l.upper.position.set(x, -0.02, z);
    for (let c = 0; c < 3; c++) {
      const claw = new THREE.Mesh(new THREE.ConeGeometry(0.008, 0.08, 4), claws);
      claw.position.set((c - 1) * 0.02, -0.53, 0.04);
      claw.rotation.x = Math.PI / 2 + 0.6;
      l.lower.add(claw);
    }
    l.upper.rotation.x = front ? 0.5 : -0.6;
    l.lower.rotation.x = front ? -1.1 : 1.2;
    body.add(l.upper);
    legs.push(l);
  }
  shadowAll(root);
  return { root, body, head, legs, hair };
}

/** Smiler: só olhos brilhantes e um sorriso cheio de dentes, desenhados num sprite aditivo. */
export function buildSmiler(): THREE.Sprite {
  const w = 512;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, w, h);
    ctx.shadowColor = '#fff';
    ctx.shadowBlur = 18;
    ctx.fillStyle = '#fff';
    for (const s of [-1, 1]) {
      ctx.beginPath();
      ctx.ellipse(w / 2 + s * 95, 70, 30, 16, s * 0.18, 0, Math.PI * 2);
      ctx.fill();
    }
    // Sorriso enorme, curvado, com dentes afiados
    const cx = w / 2;
    const top = (x: number) => 150 + Math.pow((x - cx) / 190, 2) * -55;
    const bot = (x: number) => 175 + (1 - Math.pow((x - cx) / 190, 2)) * 45;
    ctx.beginPath();
    for (let x = cx - 190; x <= cx + 190; x += 4) ctx.lineTo(x, top(x));
    for (let x = cx + 190; x >= cx - 190; x -= 4) ctx.lineTo(x, bot(x));
    ctx.closePath();
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.fillStyle = '#000';
    const teeth = 22;
    for (let i = 0; i < teeth; i++) {
      const x0 = cx - 185 + (i / teeth) * 370;
      const x1 = x0 + 370 / teeth;
      const xm = (x0 + x1) / 2;
      // vão entre dentes de cima e de baixo, em zigue-zague
      ctx.beginPath();
      ctx.moveTo(x0, (top(x0) + bot(x0)) / 2 - 4);
      ctx.lineTo(xm, top(xm) + 4);
      ctx.lineTo(x1, (top(x1) + bot(x1)) / 2 - 4);
      ctx.lineTo(xm, bot(xm) - 6);
      ctx.closePath();
      ctx.fill();
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({
    map: tex,
    color: new THREE.Color(2.4, 2.4, 2.3),
    blending: THREE.AdditiveBlending,
    transparent: true,
    depthWrite: false,
    fog: false,
  });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(1.1, 0.55, 1);
  return sprite;
}

export interface MothRig {
  root: THREE.Group;
  /** Pivôs das asas: [dianteira dir., traseira dir., dianteira esq., traseira esq.] */
  wings: THREE.Group[];
}

/** Textura de asa: marrom-escura, manchada, com ocelo claro ("olho" falso) e borda franjada. */
function wingTexture(hind: boolean): THREE.CanvasTexture {
  const w = 256;
  const h = 160;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.beginPath();
    if (hind) {
      ctx.moveTo(0, h * 0.45);
      ctx.quadraticCurveTo(w * 0.55, h * 0.05, w * 0.85, h * 0.45);
      ctx.quadraticCurveTo(w * 0.7, h * 0.95, 0, h * 0.62);
    } else {
      ctx.moveTo(0, h * 0.4);
      ctx.quadraticCurveTo(w * 0.35, 0, w * 0.98, h * 0.12);
      ctx.quadraticCurveTo(w * 0.9, h * 0.7, w * 0.55, h * 0.92);
      ctx.quadraticCurveTo(w * 0.2, h * 0.75, 0, h * 0.62);
    }
    ctx.closePath();
    ctx.fillStyle = hind ? '#3a2a1e' : '#2b2018';
    ctx.fill();
    ctx.save();
    ctx.clip();
    for (let i = 0; i < 260; i++) {
      const c = 25 + Math.random() * 45;
      ctx.fillStyle = `rgba(${c + 20},${c + 8},${c},${0.15 + Math.random() * 0.3})`;
      ctx.beginPath();
      ctx.arc(Math.random() * w, Math.random() * h, 2 + Math.random() * 9, 0, Math.PI * 2);
      ctx.fill();
    }
    // nervuras
    ctx.strokeStyle = 'rgba(15,10,8,0.6)';
    ctx.lineWidth = 2;
    for (let i = 0; i < 6; i++) {
      ctx.beginPath();
      ctx.moveTo(0, h * 0.5);
      ctx.lineTo(w * (0.5 + Math.random() * 0.5), h * (0.1 + i * 0.15));
      ctx.stroke();
    }
    // ocelo
    const ex = w * (hind ? 0.45 : 0.6);
    const ey = h * (hind ? 0.5 : 0.42);
    ctx.fillStyle = '#c9b99a';
    ctx.beginPath();
    ctx.arc(ex, ey, 17, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#120c08';
    ctx.beginPath();
    ctx.arc(ex, ey, 9, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Deathmoth: mariposa gigante peluda com olhos brilhando; a fêmea é bem maior. */
export function buildDeathmoth(female: boolean): MothRig {
  const root = new THREE.Group();
  const fur = new THREE.MeshStandardMaterial({ color: 0x3b3027, roughness: 1 });
  const thorax = new THREE.Mesh(sag(new THREE.SphereGeometry(0.1, 14, 10), 0.18, 3), fur);
  thorax.position.z = 0.04;
  const abdomenGeo = sag(new THREE.SphereGeometry(0.08, 14, 10), 0.2, 7);
  abdomenGeo.scale(1, 0.9, 2.6);
  const abdomen = new THREE.Mesh(abdomenGeo, fur);
  abdomen.position.z = -0.22;
  const head = new THREE.Mesh(sag(new THREE.SphereGeometry(0.065, 12, 8), 0.15, 5), fur);
  head.position.z = 0.16;
  root.add(thorax, abdomen, head);
  // Olhos brilhando (HDR → bloom)
  const eyeMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(3.2, 1.9, 0.7) });
  for (const s of [-1, 1]) {
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.028, 10, 8), eyeMat);
    eye.position.set(0.045 * s, 0.015, 0.2);
    root.add(eye);
    // antenas plumosas
    const ant = new THREE.Mesh(new THREE.ConeGeometry(0.018, 0.22, 5), fur);
    ant.position.set(0.04 * s, 0.09, 0.27);
    ant.rotation.set(-0.9, 0, -0.5 * s);
    root.add(ant);
  }
  const wings: THREE.Group[] = [];
  const foreMat = new THREE.MeshStandardMaterial({ map: wingTexture(false), alphaTest: 0.4, side: THREE.DoubleSide, roughness: 1 });
  const hindMat = new THREE.MeshStandardMaterial({ map: wingTexture(true), alphaTest: 0.4, side: THREE.DoubleSide, roughness: 1 });
  for (const side of [1, -1]) {
    for (const hind of [false, true]) {
      const g = new THREE.PlaneGeometry(hind ? 0.42 : 0.62, hind ? 0.3 : 0.4);
      g.translate(hind ? 0.21 : 0.31, 0, 0);
      g.rotateX(-Math.PI / 2);
      const pivot = new THREE.Group();
      pivot.position.set(0.06 * side, 0.03, hind ? -0.06 : 0.07);
      const m = new THREE.Mesh(g, hind ? hindMat : foreMat);
      m.rotation.y = hind ? 0.35 * side : -0.25 * side;
      if (side < 0) m.scale.x = -1;
      pivot.add(m);
      root.add(pivot);
      wings.push(pivot);
    }
  }
  root.scale.setScalar(female ? 1.75 : 1.1);
  shadowAll(root);
  return { root, wings };
}

/** Partygoer: alto, magro, pele amarela opaca de couro, sorriso vermelho desenhado, braços longos sem dedos. */
export function buildPartygoer(): HumanoidRig {
  const skin = new THREE.MeshStandardMaterial({ color: 0xc7a437, roughness: 0.85 });
  const rig = humanoid(
    { shoulder: 0.19, hip: 0.1, torso: 0.74, upperArm: 0.56, foreArm: 0.62, thigh: 0.56, shin: 0.6, limbR: 0.05 },
    { torso: skin, arms: skin, hands: skin, legs: skin, feet: skin },
    0.05,
  );
  const headGeo = new THREE.SphereGeometry(0.14, 20, 14);
  headGeo.scale(1, 1.08, 0.95);
  const head = new THREE.Mesh(headGeo, skin);
  head.position.y = 0.17;
  const smile = new THREE.Mesh(new THREE.TorusGeometry(0.08, 0.013, 6, 20, Math.PI), new THREE.MeshStandardMaterial({ color: 0xb01616, roughness: 0.6 }));
  smile.rotation.z = Math.PI; // arco para baixo = sorriso
  smile.position.set(0, 0.14, 0.125);
  rig.head.add(head, smile);
  shadowAll(rig.root);
  return rig;
}
