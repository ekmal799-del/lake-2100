import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';

function extractBasisAndRay(
  camera: THREE.PerspectiveCamera,
  screenU: number,
  screenV: number,
): { pos: THREE.Vector3; fwd: THREE.Vector3; ray: THREE.Vector3 } {
  camera.updateMatrixWorld(true);
  const e = camera.matrixWorld.elements;
  const pos = new THREE.Vector3(e[12], e[13], e[14]);
  const tanHalfFov =
    Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5)) / Math.max(0.001, camera.zoom);
  const right = new THREE.Vector3(e[0], e[1], e[2])
    .normalize()
    .multiplyScalar(tanHalfFov * camera.aspect);
  const up = new THREE.Vector3(e[4], e[5], e[6]).normalize().multiplyScalar(tanHalfFov);
  const fwd = new THREE.Vector3(-e[8], -e[9], -e[10]).normalize();

  const ndcX = screenU * 2 - 1;
  const ndcY = (1 - screenV) * 2 - 1;
  const ray = fwd
    .clone()
    .addScaledVector(right, ndcX)
    .addScaledVector(up, ndcY)
    .normalize();
  return { pos, fwd, ray };
}

function linearViewZFromReversedDepth(depth: number, near: number, far: number): number {
  return (near * far) / (depth * (far - near) + near);
}

describe('Reflected sun pass camera-basis ray & reversed-Z depth math', () => {
  it('reconstructs exact unjittered world rays immediately after camera position/rotation updates', () => {
    const cam = new THREE.PerspectiveCamera(58, 3392 / 2400, 0.08, 5000);
    cam.position.set(-118, 3.4, 30);
    cam.lookAt(20, 0, -10);
    cam.updateMatrixWorld(true);

    // Simulate live walker step WITHOUT caller manually calling updateMatrixWorld first
    cam.position.set(-117.7, 3.4, 29.4);
    cam.quaternion.setFromEuler(new THREE.Euler(-0.18, -1.12, 0, 'YXZ'));

    const { pos, ray } = extractBasisAndRay(cam, 0.5, 0.5);
    const expectedFwd = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion).normalize();
    expect(pos.x).toBeCloseTo(-117.7, 5);
    expect(ray.dot(expectedFwd)).toBeGreaterThan(0.999999);
  });

  it('recovers exact world Y height in meters from WebGPU reversed depth for water and dry shore', () => {
    const cam = new THREE.PerspectiveCamera(58, 3392 / 2400, 0.08, 5000);
    cam.coordinateSystem = THREE.WebGPUCoordinateSystem;
    (cam as unknown as { _reversedDepth: boolean })._reversedDepth = true;
    cam.updateProjectionMatrix();
    cam.position.set(-118, 3.4, 30);
    cam.lookAt(10, 0, -5);
    cam.updateMatrixWorld(true);

    const vp = new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    for (const [label, pt] of [
      ['water at 120 m', new THREE.Vector3(0, 0.0, -5)],
      ['boardwalk plank at 6 m', new THREE.Vector3(-112, 1.72, 28)],
      ['dry shore bank at 18 m', new THREE.Vector3(-100, 0.45, 25)],
    ] as const) {
      const clip = new THREE.Vector4(pt.x, pt.y, pt.z, 1).applyMatrix4(vp);
      const screenU = (clip.x / clip.w) * 0.5 + 0.5;
      const screenV = 1 - ((clip.y / clip.w) * 0.5 + 0.5);
      const revDepth = clip.z / clip.w;

      const { pos, fwd, ray } = extractBasisAndRay(cam, screenU, screenV);
      const viewZ = linearViewZFromReversedDepth(revDepth, cam.near, cam.far);
      const sceneDist = viewZ / Math.max(ray.dot(fwd), 0.05);
      const sceneY = pos.y + ray.y * sceneDist;
      expect(sceneY, label).toBeCloseTo(pt.y, 2);
    }
  });
});
