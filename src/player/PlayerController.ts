import * as THREE from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';
import type { Physics } from '@/physics/Physics';
import { Input } from '@/core/Input';
import { wobble } from '@/world/rng';

const RADIUS = 0.3;
const HALF_HEIGHT = 0.6; // altura total ≈ 1,8 m
const CENTER_TO_EYE = 0.72;
const WALK_SPEED = 1.9;
const RUN_SPEED = 4.2;
const GRAVITY = -9.81;
const LOOK_SENSITIVITY = 0.0021;
const STEP_WALK = 0.72; // metros por passo
const STEP_RUN = 0.95;
/** Altura dos olhos acima dos pés. */
const EYE_HEIGHT = HALF_HEIGHT + RADIUS + CENTER_TO_EYE;
/** Profundidade (água acima dos pés) a partir da qual o jogador nada em vez de andar. */
const SWIM_DEPTH = 1.3;
const SWIM_SPEED = 1.5;
const SWIM_SPRINT = 2.4;
/** Velocidade vertical nadando (subir/descer). */
const SWIM_VERTICAL = 1.9;
/** Impulso para sair da piscina pela borda (Espaço na superfície). */
const SWIM_LEAP = 5.2;

/**
 * Primeira pessoa com KinematicCharacterController do Rapier.
 * A câmera imita uma filmadora na mão: tremor de baixa frequência, balanço por passada,
 * inclinação nas curvas e solavancos (dano, estalos).
 */
export class PlayerController {
  /** Quando falso, ignora teclado/mouse (intro, pausa, morte). */
  enabled = false;
  readonly input: Input;
  /** Pés do jogador (interpolado). */
  readonly position = new THREE.Vector3();
  speed = 0;
  distance = 0;
  stamina = 1;
  sprinting = false;
  grounded = true;
  onStep?: (run: boolean) => void;
  onJump?: () => void;
  /** Ajustes por nível (o Level ! exige correr muito mais e mais tempo). */
  runSpeed = RUN_SPEED;
  /** Segundos de corrida contínua até zerar o fôlego. */
  staminaSeconds = 7;
  /** Multiplicador do balanço de câmera. */
  bobScale = 1;
  /** Multiplicador temporário de velocidade (tropeços). */
  speedMul = 1;
  /** Permite pular (Espaço). */
  canJump = true;
  /** 0..1: quanto a câmera está virada para trás (C ou botão direito). */
  lookBack = 0;
  /** Arrasto externo horizontal (m/s), somado ao movimento a cada passo (tobogãs). */
  readonly drift = new THREE.Vector2();
  /** Altura da superfície da água (Level 37) ou null se não há água. */
  waterY: number | null = null;
  /** Água acima dos pés (m); 0 fora d'água. */
  waterDepth = 0;
  /** Nadando (água acima do peito). */
  swimming = false;
  /** Olhos abaixo da superfície. */
  underwater = false;
  /** Velocidade vertical atual (m/s), para detectar quedas na água. */
  get verticalSpeed(): number {
    return this.verticalVelocity;
  }
  private jumpCooldown = 0;
  private leaping = false;

  private readonly body: RAPIER.RigidBody;
  private readonly collider: RAPIER.Collider;
  private readonly controller: RAPIER.KinematicCharacterController;

  private yaw = 0;
  private pitch = 0;
  private verticalVelocity = 0;
  private bobPhase = 0;
  private moveBlend = 0;
  private runBlend = 0;
  private strafeLean = 0;
  private yawVelocity = 0;
  private shakeAmount = 0;
  private time = 0;

  private readonly prevPos = new THREE.Vector3();
  private readonly currPos = new THREE.Vector3();
  private readonly move = new THREE.Vector3();
  private readonly right = new THREE.Vector3();
  private lastMouseX = 0;

  constructor(
    private readonly physics: Physics,
    private readonly camera: THREE.PerspectiveCamera,
    spawn: THREE.Vector3,
    dom: HTMLElement,
  ) {
    const { rapier, world } = physics;
    this.body = world.createRigidBody(rapier.RigidBodyDesc.kinematicPositionBased().setTranslation(spawn.x, spawn.y, spawn.z));
    this.collider = world.createCollider(rapier.ColliderDesc.capsule(HALF_HEIGHT, RADIUS), this.body);
    physics.excludeBody = this.body;

    this.controller = world.createCharacterController(0.02);
    this.controller.enableAutostep(0.3, 0.2, true);
    this.controller.enableSnapToGround(0.3);
    this.controller.setMaxSlopeClimbAngle(THREE.MathUtils.degToRad(45));

    this.currPos.copy(spawn);
    this.prevPos.copy(spawn);

    this.input = new Input(dom, (dx, dy) => {
      if (!this.enabled) return;
      this.yaw -= dx * LOOK_SENSITIVITY;
      this.pitch = THREE.MathUtils.clamp(this.pitch - dy * LOOK_SENSITIVITY, -1.45, 1.45);
      this.lastMouseX += dx;
    });
  }

  /** Olhos do jogador (sem o tremor), para raycasts. */
  eye(out: THREE.Vector3): THREE.Vector3 {
    return out.copy(this.position).setY(this.position.y + HALF_HEIGHT + RADIUS + CENTER_TO_EYE);
  }

  get yawAngle(): number {
    return this.yaw;
  }

  setYaw(yaw: number): void {
    this.yaw = yaw;
  }

  /** Move o corpo; `feetY` opcional põe os pés nessa altura (troca de nível). */
  teleport(x: number, z: number, feetY?: number): void {
    const y = feetY === undefined ? this.body.translation().y : feetY + HALF_HEIGHT + RADIUS + 0.02;
    if (feetY !== undefined) this.verticalVelocity = 0;
    this.body.setTranslation({ x, y, z }, true);
    this.currPos.set(x, y, z);
    this.prevPos.set(x, y, z);
  }

  /** Solavanco na câmera (0..1+). */
  shake(amount: number): void {
    this.shakeAmount = Math.min(1.5, this.shakeAmount + amount);
  }

  /** Empurrão horizontal instantâneo (ataques). */
  push(dx: number, dz: number): void {
    this.controller.computeColliderMovement(this.collider, { x: dx, y: 0, z: dz });
    const c = this.controller.computedMovement();
    const t = this.body.translation();
    this.currPos.set(t.x + c.x, t.y, t.z + c.z);
    this.prevPos.copy(this.currPos);
    this.body.setNextKinematicTranslation(this.currPos);
  }

  /** Chamado a cada passo fixo de física. */
  fixedUpdate(dt: number): void {
    const inp = this.input;
    const on = this.enabled;
    const forward = on ? (inp.down('KeyW') ? 1 : 0) - (inp.down('KeyS') ? 1 : 0) : 0;
    const strafe = on ? (inp.down('KeyD') ? 1 : 0) - (inp.down('KeyA') ? 1 : 0) : 0;
    const wantsRun = on && (inp.down('ShiftLeft') || inp.down('ShiftRight')) && forward > 0;

    // Fôlego: correr gasta, andar recupera; sem fôlego, só anda até recuperar 30%
    if (wantsRun && this.stamina > 0 && (this.sprinting || this.stamina > 0.3)) {
      this.sprinting = true;
      this.stamina = Math.max(0, this.stamina - dt / this.staminaSeconds);
    } else {
      this.sprinting = false;
      this.stamina = Math.min(1, this.stamina + dt / (forward || strafe ? 11 : 6));
    }
    const t0 = this.body.translation();
    const feetY = t0.y - HALF_HEIGHT - RADIUS;
    const depth = this.waterY === null ? 0 : Math.max(0, this.waterY - feetY);
    this.waterDepth = depth;
    this.swimming = depth > SWIM_DEPTH;
    // Andar com água pela canela/joelho cansa e freia; nadando é mais lento ainda
    const wade = this.swimming ? 1 : 1 - Math.min(depth, 1.2) * 0.32;
    const base = this.swimming ? (this.sprinting ? SWIM_SPRINT : SWIM_SPEED) : this.sprinting ? this.runSpeed : WALK_SPEED;
    const speed = base * wade * this.speedMul;

    this.move.set(strafe, 0, -forward);
    if (this.move.lengthSq() > 0) this.move.normalize().multiplyScalar(speed * dt);
    this.move.applyAxisAngle(THREE.Object3D.DEFAULT_UP, this.yaw);
    this.move.x += this.drift.x * dt;
    this.move.z += this.drift.y * dt;

    this.jumpCooldown -= dt;
    this.grounded = this.controller.computedGrounded();
    if (this.swimming && this.waterY !== null) {
      // Flutua com os olhos logo acima da superfície; Espaço sobe (ou salta para a borda), X mergulha,
      // e nadar para a frente olhando para baixo/cima também desce/sobe.
      const floatFeet = this.waterY + 0.12 - EYE_HEIGHT;
      const up = on && inp.down('Space');
      const dive = on && inp.down('KeyX');
      let target = THREE.MathUtils.clamp((floatFeet - feetY) * 1.6, -1.2, 0.9);
      const looking = Math.sin(this.pitch);
      if (forward > 0 && (looking < -0.3 || (looking > 0.25 && feetY < floatFeet - 0.2))) target = looking * SWIM_VERTICAL * 1.2;
      if (dive) target = -SWIM_VERTICAL;
      if (up && !this.leaping) {
        if (feetY > floatFeet - 0.35 && this.jumpCooldown <= 0) {
          this.verticalVelocity = SWIM_LEAP;
          this.jumpCooldown = 0.9;
          this.leaping = true;
        } else target = SWIM_VERTICAL;
      }
      // Saltando para fora: gravidade normal até começar a cair
      if (this.leaping) {
        this.verticalVelocity += GRAVITY * dt;
        if (this.verticalVelocity <= 0) this.leaping = false;
      } else this.verticalVelocity += (target - this.verticalVelocity) * Math.min(1, dt * 3.5);
    } else if (this.grounded) {
      this.leaping = false;
      this.verticalVelocity = -0.1;
      if (on && this.canJump && inp.down('Space') && this.jumpCooldown <= 0) {
        this.verticalVelocity = 4.4; // ~1 m de altura: dá para saltar macas e carrinhos caídos
        this.jumpCooldown = 0.45;
        this.onJump?.();
      }
    } else this.verticalVelocity += GRAVITY * dt;
    this.move.y = this.verticalVelocity * dt;

    this.controller.computeColliderMovement(this.collider, this.move);
    const corrected = this.controller.computedMovement();
    const t = this.body.translation();

    this.prevPos.copy(this.currPos);
    this.currPos.set(t.x + corrected.x, t.y + corrected.y, t.z + corrected.z);
    this.body.setNextKinematicTranslation(this.currPos);

    const horizontal = Math.hypot(corrected.x, corrected.z);
    this.speed = horizontal / dt;
    this.distance += horizontal;

    // Passos: cada π de fase = um passo
    const stepLen = this.sprinting ? STEP_RUN : STEP_WALK;
    const before = Math.floor(this.bobPhase / Math.PI);
    this.bobPhase += (horizontal / stepLen) * Math.PI;
    if (Math.floor(this.bobPhase / Math.PI) !== before) this.onStep?.(this.sprinting);

    this.strafeLean = THREE.MathUtils.lerp(this.strafeLean, strafe, 1 - Math.exp(-dt * 4));
  }

  /** Chamado a cada frame de render; interpola posição e aplica o "jeito de filmadora na mão". */
  update(alpha: number, dt: number): void {
    this.time += dt;
    const e = this.time;
    this.position.lerpVectors(this.prevPos, this.currPos, alpha);
    this.position.y -= HALF_HEIGHT + RADIUS;

    const moving = this.speed > 0.3 ? 1 : 0;
    this.moveBlend = THREE.MathUtils.lerp(this.moveBlend, moving, 1 - Math.exp(-dt * 6));
    this.runBlend = THREE.MathUtils.lerp(this.runBlend, this.sprinting ? 1 : 0, 1 - Math.exp(-dt * 4));
    this.shakeAmount = Math.max(0, this.shakeAmount - dt * 1.6);
    this.yawVelocity = THREE.MathUtils.lerp(this.yawVelocity, this.lastMouseX, 1 - Math.exp(-dt * 10));
    this.lastMouseX = 0;

    const bobAmp = (0.03 + this.runBlend * 0.035) * (1 + this.runBlend * (this.bobScale - 1));
    const wantBack = this.enabled && (this.input.down('KeyC') || this.input.down('Mouse2')) ? 1 : 0;
    this.lookBack = THREE.MathUtils.lerp(this.lookBack, wantBack, 1 - Math.exp(-dt * 7));
    const bobY = -Math.abs(Math.sin(this.bobPhase)) * bobAmp * this.moveBlend;
    const bobX = Math.cos(this.bobPhase) * bobAmp * 0.6 * this.moveBlend;

    // Tremor de mão: sempre presente, maior andando/correndo e quando cansado
    const tired = 1 - this.stamina;
    const hand = 1 + this.moveBlend * 0.8 + this.runBlend * 1.5 + tired * 1.2;
    const breathe = Math.sin(e * (1.4 + tired * 2.2)) * (0.004 + tired * 0.01);
    const sh = this.shakeAmount * this.shakeAmount;
    const pitchOff = wobble(e, 0.9) * 0.004 * hand + breathe + bobY * 0.35 + (Math.random() - 0.5) * sh * 0.05;
    const yawOff = wobble(e + 17, 0.6) * 0.006 * hand + bobX * 0.15 + (Math.random() - 0.5) * sh * 0.05;
    const roll =
      wobble(e + 31, 0.45) * 0.008 * hand -
      this.strafeLean * 0.02 -
      THREE.MathUtils.clamp(this.yawVelocity * 0.0009, -0.04, 0.04) +
      Math.sin(this.bobPhase) * 0.008 * this.moveBlend +
      (Math.random() - 0.5) * sh * 0.06;

    const eyeY = this.position.y + EYE_HEIGHT;
    const right = this.right.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    this.camera.position.set(this.position.x, eyeY + bobY, this.position.z).addScaledVector(right, bobX);
    this.underwater = this.waterY !== null && this.camera.position.y < this.waterY;
    // Olhar para trás gira a câmera 180° sem mudar a direção da corrida
    const back = THREE.MathUtils.smoothstep(this.lookBack, 0, 1) * Math.PI;
    this.camera.rotation.set(this.pitch * (1 - this.lookBack * 0.6) + pitchOff, this.yaw + yawOff + back, roll, 'YXZ');
  }

  dispose(): void {
    this.input.dispose();
    this.physics.world.removeCharacterController(this.controller);
  }
}
