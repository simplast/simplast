import * as THREE from "three";
import type { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { CAMERA_DEFAULT_DISTANCE } from "./constants";

const _viewOffset = new THREE.Vector3();

/** Fixed default orbit: distance 650, target at origin, diagonal view. */
export function setDefaultCameraView(
  camera: THREE.PerspectiveCamera,
  controls: OrbitControls,
  distance = CAMERA_DEFAULT_DISTANCE,
) {
  controls.target.set(0, 0, 0);
  _viewOffset.set(1, 0.55, 1).normalize().multiplyScalar(distance);
  camera.position.copy(controls.target).add(_viewOffset);
  controls.update();
  updateCameraClipPlanes(camera, controls);
}

export function updateCameraClipPlanes(camera: THREE.PerspectiveCamera, controls: OrbitControls) {
  const dist = camera.position.distanceTo(controls.target);
  const desiredNear = THREE.MathUtils.clamp(dist * 0.065, 0.0008, 2.5);
  const desiredFar = THREE.MathUtils.clamp(Math.max(400, dist * 180), 400, 100000);
  if (Math.abs(camera.near - desiredNear) > 1e-6 || Math.abs(camera.far - desiredFar) > 0.5) {
    camera.near = desiredNear;
    camera.far = desiredFar;
    camera.updateProjectionMatrix();
  }
}
