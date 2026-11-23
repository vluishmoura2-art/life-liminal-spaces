import * as THREE from 'three';
import type { MaterialLibrary } from '@/world/materials';
import { buildDeathmoth, buildFaceling, buildHound, buildPartygoer, buildSkinStealer, buildSmiler } from '@/entities/models';

/** Distância à frente da câmera onde os objetos de aquecimento são postos (dentro do cone da lanterna). */
const WARMUP_DISTANCE = 2;
const WARMUP_TARGET_SIZE = 64;

/**
 * Pré-compila, durante o carregamento, todas as variantes de shader que o jogo vai usar.
 * Sem isso, a primeira vez que um material/entidade aparece (ou que a lanterna liga) trava
 * o jogo por até segundos compilando no meio da partida.
 *
 * Faz renderizações reais (não só `renderer.compile`) num alvo pequeno fora da tela, porque só
 * assim os programas de profundidade da passada de sombra também são gerados. Cobre:
 * malha comum e instanciada (com e sem cor por instância), com/sem receber e projetar sombra,
 * lanterna ligada (com sombra) e desligada, e todas as entidades.
 */
export function warmUpShaders(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  materials: MaterialLibrary,
  extraMaterials: readonly THREE.Material[],
  flashlight: THREE.SpotLight,
  /** Objetos reais do jogo para renderizar uma vez (ex.: a horda), com suas variantes exatas. */
  realObjects: readonly THREE.Object3D[] = [],
): void {
  const group = new THREE.Group();
  const box = new THREE.BoxGeometry(0.05, 0.05, 0.05);
  const { standard, instanced } = materials.allForWarmup();

  for (const m of [...standard, ...extraMaterials]) {
    for (const shadows of [true, false]) {
      const mesh = new THREE.Mesh(box, m);
      mesh.receiveShadow = shadows;
      mesh.castShadow = shadows;
      group.add(mesh);
    }
    group.add(new THREE.InstancedMesh(box, m, 1)); // ex.: placas EXIT instanciadas, sem sombra
  }
  for (const m of [...instanced, ...extraMaterials]) {
    const colored = new THREE.InstancedMesh(box, m, 1);
    colored.setColorAt(0, new THREE.Color(1, 1, 1)); // luminárias: cor por instância
    const shadowed = new THREE.InstancedMesh(box, m, 1);
    shadowed.receiveShadow = true;
    shadowed.castShadow = true;
    const plain = new THREE.InstancedMesh(box, m, 1); // placas EXIT: sem cor por instância, sem sombra
    group.add(colored, shadowed, plain);
  }
  // Entidades: com sombra (mundo explorável) e sem sombra (horda do Level !)
  const rand = Math.random;
  const rigs = () => [buildFaceling(rand).root, buildFaceling(rand, true, true).root, buildSkinStealer().root, buildPartygoer().root, buildHound().root, buildDeathmoth(true).root, buildSmiler()];
  for (const o of rigs()) group.add(o);
  for (const o of rigs()) {
    o.traverse((c) => {
      c.castShadow = false;
      c.receiveShadow = false;
    });
    group.add(o);
  }

  // Bem à frente da câmera: dentro do campo de visão e do cone de sombra da lanterna
  camera.updateMatrixWorld();
  const forward = camera.getWorldDirection(new THREE.Vector3());
  camera.getWorldPosition(group.position).addScaledVector(forward, WARMUP_DISTANCE);
  scene.add(group);
  const restore = realObjects.map((o) => ({ o, parent: o.parent, visible: o.visible, position: o.position.clone() }));
  for (const r of restore) {
    group.add(r.o);
    r.o.position.set(0, -1, 0);
    r.o.visible = true;
  }

  const target = new THREE.WebGLRenderTarget(WARMUP_TARGET_SIZE, WARMUP_TARGET_SIZE, { type: THREE.HalfFloatType });
  const saved = { castShadow: flashlight.castShadow, intensity: flashlight.intensity };
  const previousTarget = renderer.getRenderTarget();
  renderer.setRenderTarget(target);
  for (const lanternOn of [true, false]) {
    flashlight.castShadow = lanternOn;
    flashlight.intensity = lanternOn ? 70 : 0;
    renderer.render(scene, camera);
  }
  renderer.setRenderTarget(previousTarget);
  flashlight.castShadow = saved.castShadow;
  flashlight.intensity = saved.intensity;

  for (const r of restore) {
    r.parent?.add(r.o);
    r.o.position.copy(r.position);
    r.o.visible = r.visible;
  }
  scene.remove(group);
  target.dispose();
  group.traverse((o) => {
    if (o instanceof THREE.Mesh || o instanceof THREE.Sprite) o.geometry.dispose();
  });
  box.dispose();
}
