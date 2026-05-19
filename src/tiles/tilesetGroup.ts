import * as THREE from "three";
import type { TilesRenderer } from "3d-tiles-renderer";

/** Keep tileset centered around world origin (official example behavior). */
export function centerTilesetGroup(
  tiles: TilesRenderer,
  fitBox: THREE.Box3,
  fitSphere: THREE.Sphere,
) {
  if (tiles.getBoundingBox(fitBox)) {
    fitBox.getCenter(tiles.group.position);
    tiles.group.position.multiplyScalar(-1);
  } else if (tiles.getBoundingSphere(fitSphere)) {
    tiles.group.position.copy(fitSphere.center);
    tiles.group.position.multiplyScalar(-1);
  }
}

export function applyZUpRotation(tiles: TilesRenderer, applyZUp: boolean) {
  tiles.group.rotation.x = applyZUp ? -Math.PI / 2 : 0;
}
