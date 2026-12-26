import * as THREE from 'three/webgpu';
import { float, specularColor, specularColorBlended, specularF90, vec3 } from 'three/tsl';

/**
 * Standard material whose mirror-like reflection can be scaled per pixel. Needles, moss and soil trap
 * light between their fibres; with the full Fresnel term they would reflect the whole sky at grazing
 * angles and look like grey, smooth plaster, even under trees.
 */
export class GroundNodeMaterial extends THREE.MeshStandardNodeMaterial {
  /** Share of the reflection that remains, 0..1. */
  reflectanceNode: THREE.Node<'float'> = float(1);

  override setupSpecular(): void {
    const share = this.reflectanceNode.toVar();
    // A dielectric: metalness plays no part in the ground's reflection
    specularColor.assign(vec3(0.04).mul(share));
    specularColorBlended.assign(vec3(0.04).mul(share));
    specularF90.assign(share);
  }
}
