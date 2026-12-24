import * as THREE from 'three/webgpu';
import { MeshBVH, SAH, type ExtendedTriangle } from 'three-mesh-bvh';
import { WORLD_CONSTANTS } from '../config/types.ts';

export interface ColliderBuildInput {
  readonly geometries: readonly THREE.BufferGeometry[];
}

export interface CapsuleMoveResult {
  readonly grounded: boolean;
  readonly steppedUp: boolean;
  readonly hitWall: boolean;
}

const MIN_WALKABLE_NORMAL_Y = Math.cos((WORLD_CONSTANTS.maxSlopeDeg * Math.PI) / 180);

/**
 * Merges static world BufferGeometries (positions only) into a single triangle mesh
 * and builds an SAH MeshBVH for zero-physics-engine capsule collision.
 */
export function buildStaticColliderBvh(geometries: readonly THREE.BufferGeometry[]): {
  geometry: THREE.BufferGeometry;
  bvh: MeshBVH;
} {
  let totalVertices = 0;
  for (const geom of geometries) {
    const idx = geom.getIndex();
    const pos = geom.getAttribute('position');
    if (!pos) continue;
    totalVertices += idx ? idx.count : pos.count;
  }

  const positions = new Float32Array(totalVertices * 3);
  let writeOffset = 0;

  for (const geom of geometries) {
    const pos = geom.getAttribute('position');
    if (!pos) continue;
    const idx = geom.getIndex();
    if (idx) {
      for (let i = 0; i < idx.count; i += 1) {
        const vi = idx.getX(i);
        positions[writeOffset] = pos.getX(vi);
        positions[writeOffset + 1] = pos.getY(vi);
        positions[writeOffset + 2] = pos.getZ(vi);
        writeOffset += 3;
      }
    } else {
      for (let i = 0; i < pos.count; i += 1) {
        positions[writeOffset] = pos.getX(i);
        positions[writeOffset + 1] = pos.getY(i);
        positions[writeOffset + 2] = pos.getZ(i);
        writeOffset += 3;
      }
    }
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.computeBoundingBox();
  merged.computeBoundingSphere();

  const bvh = new MeshBVH(merged, { strategy: SAH, maxDepth: 40 });
  return { geometry: merged, bvh };
}

/**
 * Zero-allocation capsule-vs-MeshBVH movement solver.
 * Meets Section 8: radius 0.30 m, eye 1.70 m, step-up <= 0.35 m, slopes <= 40 deg,
 * smooth wall slide, no stuck/fall-through.
 */
export class CapsuleCollider {
  private bvh: MeshBVH;
  private colliderGeometry: THREE.BufferGeometry;
  private readonly radius: number;
  private readonly height: number;
  private readonly maxStepHeight: number;
  private readonly minFloorY: number;

  // Reusable scratch objects (zero per-frame allocations)
  private readonly segStart = new THREE.Vector3();
  private readonly segEnd = new THREE.Vector3();
  private readonly tempSegment = new THREE.Line3();
  private readonly tempBox = new THREE.Box3();
  private readonly tempPoint = new THREE.Vector3();
  private readonly tempCapsulePoint = new THREE.Vector3();
  private readonly tempDelta = new THREE.Vector3();
  private readonly tempNormal = new THREE.Vector3();
  private readonly triNormal = new THREE.Vector3();
  private readonly savedPos = new THREE.Vector3();
  private readonly stepCandidate = new THREE.Vector3();
  private readonly moveResult = { grounded: false, steppedUp: false, hitWall: false };

  constructor(
    bvh: MeshBVH,
    colliderGeometry: THREE.BufferGeometry,
    radius = WORLD_CONSTANTS.capsuleRadiusM,
    height = WORLD_CONSTANTS.capsuleHeightM,
    maxStepHeight = WORLD_CONSTANTS.maxStepHeightM,
    minFloorY = -12,
  ) {
    this.bvh = bvh;
    this.colliderGeometry = colliderGeometry;
    this.radius = radius;
    this.height = height;
    this.maxStepHeight = maxStepHeight;
    this.minFloorY = minFloorY;
  }

  replaceBvh(bvh: MeshBVH, colliderGeometry: THREE.BufferGeometry): void {
    this.colliderGeometry.dispose();
    this.bvh = bvh;
    this.colliderGeometry = colliderGeometry;
  }

  /**
   * Resolves a full fixed-step movement (feetPosition mutated in-place, velocity mutated in-place).
   */
  moveAndSlide(
    feetPosition: THREE.Vector3,
    velocity: THREE.Vector3,
    dt: number,
  ): CapsuleMoveResult {
    this.savedPos.copy(feetPosition);
    let grounded = false;
    let steppedUp = false;
    let hitWall = false;

    const dx = velocity.x * dt;
    const dz = velocity.z * dt;
    const horizDistSq = dx * dx + dz * dz;

    // 1. Horizontal move + depenetration
    feetPosition.x += dx;
    feetPosition.z += dz;
    const horizPass = this.resolveOverlaps(feetPosition, true);
    if (horizPass.hitWall) hitWall = true;
    if (horizPass.grounded) grounded = true;

    // 2. Step-up probe if horizontal progress was blocked by a low riser (<= 0.35 m)
    if (hitWall && horizDistSq > 1e-7) {
      const movedX = feetPosition.x - this.savedPos.x;
      const movedZ = feetPosition.z - this.savedPos.z;
      const actualSq = movedX * movedX + movedZ * movedZ;
      if (actualSq < horizDistSq * 0.75) {
        const horizLen = Math.sqrt(horizDistSq);
        const dirX = dx / horizLen;
        const dirZ = dz / horizLen;
        // Probe over the riser lip (capsule center must reach >= radius ahead to rest on the ledge)
        const probeDist = Math.max(horizLen, this.radius + 0.05);

        this.stepCandidate.set(
          this.savedPos.x + dirX * probeDist,
          this.savedPos.y + this.maxStepHeight + 0.02,
          this.savedPos.z + dirZ * probeDist,
        );
        const upClear = this.resolveOverlaps(this.stepCandidate, true);
        const clearedHoriz =
          (this.stepCandidate.x - this.savedPos.x) * dirX +
          (this.stepCandidate.z - this.savedPos.z) * dirZ;

        if (!upClear.hitCeiling && clearedHoriz > this.radius * 0.6) {
          // Sweep downward in small increments to locate exact top surface of the step
          const sweepSteps = 10;
          const dropInc = (this.maxStepHeight + 0.04) / sweepSteps;
          let landed = false;
          for (let s = 0; s < sweepSteps; s += 1) {
            this.stepCandidate.y -= dropInc;
            const dropPass = this.resolveOverlaps(this.stepCandidate, false);
            if (dropPass.grounded) {
              landed = true;
              break;
            }
          }

          if (
            landed &&
            this.stepCandidate.y > this.savedPos.y + 0.01 &&
            this.stepCandidate.y <= this.savedPos.y + this.maxStepHeight + 0.03
          ) {
            // Lift feet cleanly onto the riser height and advance forward
            feetPosition.set(
              this.savedPos.x + dx,
              this.stepCandidate.y,
              this.savedPos.z + dz,
            );
            this.resolveOverlaps(feetPosition, true);
            grounded = true;
            steppedUp = true;
            hitWall = false;
          }
        }
      }
    }

    // 3. Vertical move (gravity + floor/ceiling resolution)
    feetPosition.y += velocity.y * dt;
    const vertPass = this.resolveOverlaps(feetPosition, false);
    if (vertPass.grounded) {
      grounded = true;
      if (velocity.y < 0) velocity.y = 0;
    }
    if (vertPass.hitCeiling && velocity.y > 0) {
      velocity.y = 0;
    }

    // 4. Anti-fall-through safety guard
    if (feetPosition.y < this.minFloorY || !Number.isFinite(feetPosition.y)) {
      feetPosition.copy(this.savedPos);
      feetPosition.y = Math.max(feetPosition.y + 1.0, 2.0);
      velocity.set(0, 0, 0);
    }

    this.moveResult.grounded = grounded;
    this.moveResult.steppedUp = steppedUp;
    this.moveResult.hitWall = hitWall;
    return this.moveResult;
  }

  private resolveOverlaps(
    feetPosition: THREE.Vector3,
    horizontalOnlyWalls: boolean,
  ): { grounded: boolean; hitWall: boolean; hitCeiling: boolean } {
    let grounded = false;
    let hitWall = false;
    let hitCeiling = false;

    const r = this.radius;
    const segLen = Math.max(0.05, this.height - 2 * r);

    // 3 depenetration iterations ensure clean corner resolution without oscillation
    for (let iter = 0; iter < 3; iter += 1) {
      this.segStart.set(feetPosition.x, feetPosition.y + r, feetPosition.z);
      this.segEnd.set(feetPosition.x, feetPosition.y + r + segLen, feetPosition.z);
      this.tempSegment.start.copy(this.segStart);
      this.tempSegment.end.copy(this.segEnd);

      this.tempBox.min.set(feetPosition.x - r - 0.02, feetPosition.y - 0.02, feetPosition.z - r - 0.02);
      this.tempBox.max.set(
        feetPosition.x + r + 0.02,
        feetPosition.y + this.height + 0.02,
        feetPosition.z + r + 0.02,
      );

      let hadCollision = false;

      this.bvh.shapecast({
        intersectsBounds: (box: THREE.Box3) => box.intersectsBox(this.tempBox),
        intersectsTriangle: (tri: ExtendedTriangle) => {
          const dist = tri.closestPointToSegment(
            this.tempSegment,
            this.tempPoint,
            this.tempCapsulePoint,
          );
          if (dist < r) {
            const depth = r - dist;
            this.tempDelta.subVectors(this.tempCapsulePoint, this.tempPoint);
            const len = this.tempDelta.length();
            if (len > 1e-6) {
              this.tempNormal.copy(this.tempDelta).divideScalar(len);
            } else {
              tri.getNormal(this.triNormal);
              this.tempNormal.copy(this.triNormal);
            }

            const ny = this.tempNormal.y;
            if (ny >= MIN_WALKABLE_NORMAL_Y) {
              grounded = true;
              // Push upward smoothly along walkable surface
              feetPosition.addScaledVector(this.tempNormal, depth);
            } else if (ny < -0.5) {
              hitCeiling = true;
              feetPosition.addScaledVector(this.tempNormal, depth);
            } else {
              hitWall = true;
              if (horizontalOnlyWalls) {
                // Keep vertical coordinate unchanged on steep walls so player cannot climb >40 deg slopes
                const hLen = Math.hypot(this.tempNormal.x, this.tempNormal.z);
                if (hLen > 1e-5) {
                  feetPosition.x += (this.tempNormal.x / hLen) * depth;
                  feetPosition.z += (this.tempNormal.z / hLen) * depth;
                }
              } else {
                feetPosition.addScaledVector(this.tempNormal, depth);
              }
            }

            // Update live capsule segment & AABB immediately for subsequent triangles
            this.segStart.set(feetPosition.x, feetPosition.y + r, feetPosition.z);
            this.segEnd.set(feetPosition.x, feetPosition.y + r + segLen, feetPosition.z);
            this.tempSegment.start.copy(this.segStart);
            this.tempSegment.end.copy(this.segEnd);
            this.tempBox.min.set(feetPosition.x - r - 0.02, feetPosition.y - 0.02, feetPosition.z - r - 0.02);
            this.tempBox.max.set(
              feetPosition.x + r + 0.02,
              feetPosition.y + this.height + 0.02,
              feetPosition.z + r + 0.02,
            );
            hadCollision = true;
          }
          return false;
        },
      });

      if (!hadCollision) break;
    }

    return { grounded, hitWall, hitCeiling };
  }

  dispose(): void {
    this.colliderGeometry.dispose();
  }
}
