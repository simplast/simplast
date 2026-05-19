import type * as THREE from "three";
import type { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { RuntimeDisplayStats, RuntimeRendererStats } from "./types";

export function buildRuntimeDisplayStats(
  rendererStats: RuntimeRendererStats,
  camera: THREE.PerspectiveCamera,
  controls: OrbitControls,
  downloadedBytes: number,
): RuntimeDisplayStats {
  const dist = camera.position.distanceTo(controls.target);
  return {
    ...rendererStats,
    downloadedMB: downloadedBytes / (1024 * 1024),
    cameraDistance: dist,
    cameraNear: camera.near,
    cameraFar: camera.far,
    depthRangeRatio: camera.far / Math.max(camera.near, 1e-6),
  };
}
