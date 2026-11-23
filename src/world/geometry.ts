import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/** Executa um gerador de etapas até o fim e devolve o resultado. */
export function runToEnd<T>(gen: Generator<void, T, void>): T {
  let r = gen.next();
  while (!r.done) r = gen.next();
  return r.value;
}

/**
 * Caixa com UVs em escala de mundo: 1 repetição de textura a cada `tile` metros,
 * independente do tamanho da caixa (paredes de 4 m e pilares de 0,9 m ficam com a mesma escala).
 */
export function boxGeometry(w: number, h: number, d: number, tile: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  const uv = g.getAttribute('uv') as THREE.BufferAttribute;
  // Ordem das faces do BoxGeometry: +x, -x, +y, -y, +z, -z (4 vértices cada)
  const dims: [number, number][] = [
    [d, h],
    [d, h],
    [w, d],
    [w, d],
    [w, h],
    [w, h],
  ];
  for (let i = 0; i < uv.count; i++) {
    const face = dims[Math.floor(i / 4)];
    if (face) uv.setXY(i, (uv.getX(i) * face[0]) / tile, (uv.getY(i) * face[1]) / tile);
  }
  return g;
}

/** Plano horizontal (chão para cima, teto para baixo). */
export function flatGeometry(w: number, d: number, tile: number, facingUp: boolean): THREE.BufferGeometry {
  const g = new THREE.PlaneGeometry(w, d);
  g.rotateX(facingUp ? -Math.PI / 2 : Math.PI / 2);
  const uv = g.getAttribute('uv') as THREE.BufferAttribute;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, (uv.getX(i) * w) / tile, (uv.getY(i) * d) / tile);
  return g;
}

/** Cilindro ao longo do eixo Y. */
export function cylinderGeometry(radius: number, length: number, tile: number, segments = 10): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(radius, radius, length, segments, 1, false);
  const uv = g.getAttribute('uv') as THREE.BufferAttribute;
  const circumference = Math.PI * 2 * radius;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, (uv.getX(i) * circumference) / tile, (uv.getY(i) * length) / tile);
  return g;
}

/** Poça com contorno irregular, já deitada no chão (UV em metros). */
export function puddleGeometry(radius: number, rand: () => number): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  const n = 18;
  const phase = rand() * 10;
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * Math.PI * 2;
    const r = radius * (0.75 + 0.25 * Math.sin(a * 3 + phase) * 0.6 + rand() * 0.18);
    const x = Math.cos(a) * r;
    const y = Math.sin(a) * r * 0.7;
    if (i === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  }
  const g = new THREE.ShapeGeometry(shape, 1);
  g.rotateX(-Math.PI / 2);
  return g;
}

const tmpMatrix = new THREE.Matrix4();
const tmpQuat = new THREE.Quaternion();
const tmpEuler = new THREE.Euler();
const tmpPos = new THREE.Vector3();
const ONE = new THREE.Vector3(1, 1, 1);

/**
 * Junta geometrias por material para reduzir draw calls:
 * cada chunk vira ~10 meshes, independente de quantas paredes/caixas tenha.
 */
export class MeshBatch {
  private readonly parts = new Map<string, THREE.BufferGeometry[]>();

  add(key: string, geo: THREE.BufferGeometry, x: number, y: number, z: number, rotY = 0, rotX = 0, rotZ = 0): void {
    tmpEuler.set(rotX, rotY, rotZ, 'YXZ');
    tmpQuat.setFromEuler(tmpEuler);
    tmpMatrix.compose(tmpPos.set(x, y, z), tmpQuat, ONE);
    geo.applyMatrix4(tmpMatrix);
    let list = this.parts.get(key);
    if (!list) {
      list = [];
      this.parts.set(key, list);
    }
    list.push(geo);
  }

  build(getMaterial: (key: string) => THREE.Material, shadows = true): THREE.Group {
    return runToEnd(this.buildSteps(getMaterial, shadows));
  }

  /** Igual a `build`, mas devolve o controle (yield) depois de mesclar cada material. */
  *buildSteps(getMaterial: (key: string) => THREE.Material, shadows = true): Generator<void, THREE.Group, void> {
    const group = new THREE.Group();
    for (const [key, geos] of this.parts) {
      const merged = mergeGeometries(geos, false);
      geos.forEach((g) => g.dispose());
      if (!merged) continue;
      merged.computeBoundingSphere();
      const mesh = new THREE.Mesh(merged, getMaterial(key));
      mesh.castShadow = shadows;
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      group.add(mesh);
      yield;
    }
    this.parts.clear();
    return group;
  }
}
