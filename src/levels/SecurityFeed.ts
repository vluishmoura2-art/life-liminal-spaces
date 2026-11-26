import * as THREE from 'three';
import type { LevelId } from '@/core/config';
import type { CameraSpot } from './explore/spots';

/** Varredura lentíssima da câmera fixa (rad, rad/s). */
const PAN_AMPLITUDE = 0.05;
const PAN_SPEED = 0.11;
/** Câmera do Level !: no teto, perto da parede, olhando o corredor. */
const RUN_FEED: CameraSpot = { x: 0.9, z: 6, h: 2.6, yaw: 0.03, pitch: -0.1 };

export const CAM_LABELS: Record<LevelId, string> = {
  0: 'CAM 01 — LEVEL 0 / SETOR B',
  1: 'CAM 02 — LEVEL 1 / DOCA 3',
  2: 'CAM 03 — LEVEL 2 / TÚNEL 7',
  '!': 'CAM !! — LEVEL ! / ALA 13',
  37: 'CAM 37 — LEVEL 37 / SALÃO DE PILARES',
  94: 'CAM 94 — LEVEL 94 / RUA DAS MAQUETES',
  188: 'CAM 188 — LEVEL 188 / PÁTIO INTERNO',
};

/** Câmera de segurança ao vivo do menu principal. */
export class SecurityFeed {
  level: LevelId = 0;
  readonly position = new THREE.Vector3();
  private yaw = 0;
  private pitch = 0;

  aim(level: LevelId, spot: CameraSpot): void {
    this.level = level;
    this.position.set(spot.x, spot.h, spot.z);
    this.yaw = spot.yaw;
    this.pitch = spot.pitch;
  }

  aimAtRunCorridor(): void {
    this.aim('!', RUN_FEED);
  }

  /** Câmera ahead do ponto para escolher a luminária que pisca de leve. */
  pointAhead(distance: number, out: THREE.Vector3): THREE.Vector3 {
    return out.set(this.position.x - Math.sin(this.yaw) * distance, this.position.y, this.position.z - Math.cos(this.yaw) * distance);
  }

  apply(camera: THREE.Camera, elapsed: number): void {
    camera.position.copy(this.position);
    camera.rotation.set(this.pitch, this.yaw + Math.sin(elapsed * PAN_SPEED) * PAN_AMPLITUDE, 0, 'YXZ');
  }

  get label(): string {
    return CAM_LABELS[this.level];
  }
}
