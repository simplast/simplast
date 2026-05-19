import type * as THREE from "three";
import type { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { TilesRenderer } from "3d-tiles-renderer";

const ELEVATION_BANDS = [0.2, 0.45, 0.65];

export type IdlePrefetchState = {
  step: number;
  idleFrameCount: number;
};

export type IdlePrefetchContext = {
  tiles: TilesRenderer;
  camera: THREE.PerspectiveCamera;
  prefetchCamera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  renderer: THREE.WebGLRenderer;
  state: IdlePrefetchState;
  loadedCount: number;
  expectedTileCount: number | null;
  isDownloadIdle: boolean;
};

/** Returns true when a prefetch camera step was executed. */
export function runIdlePrefetchStep(ctx: IdlePrefetchContext): boolean {
  const { tiles, camera, prefetchCamera, controls, renderer, state } = ctx;
  const expectedTileCount = ctx.expectedTileCount;
  const isComplete =
    expectedTileCount !== null && ctx.loadedCount >= expectedTileCount;

  if (isComplete) {
    state.idleFrameCount = 0;
    return false;
  }
  if (!ctx.isDownloadIdle) {
    state.idleFrameCount = 0;
    return false;
  }

  state.idleFrameCount += 1;
  if (state.idleFrameCount < 45) return false;

  const target = controls.target;
  const step = state.step;
  const azimuth = ((step % 16) / 16) * Math.PI * 2;
  const elevation = ELEVATION_BANDS[Math.floor(step / 16) % ELEVATION_BANDS.length];
  const distanceScale = 1.3 + Math.floor(step / (16 * ELEVATION_BANDS.length)) * 0.35;
  const distance = Math.max(10, camera.position.distanceTo(target) * distanceScale);
  const planar = Math.cos(elevation) * distance;

  prefetchCamera.position.set(
    target.x + Math.cos(azimuth) * planar,
    target.y + Math.sin(elevation) * distance,
    target.z + Math.sin(azimuth) * planar,
  );
  prefetchCamera.near = camera.near;
  prefetchCamera.far = camera.far;
  prefetchCamera.aspect = camera.aspect;
  prefetchCamera.updateProjectionMatrix();
  prefetchCamera.updateMatrixWorld(true);

  tiles.setCamera(prefetchCamera);
  tiles.setResolutionFromRenderer(prefetchCamera, renderer);
  tiles.update();
  tiles.setCamera(camera);
  tiles.setResolutionFromRenderer(camera, renderer);
  tiles.update();

  state.step += 1;
  state.idleFrameCount = 0;
  return true;
}

export function formatIdlePrefetchStatus(loadedCount: number, expectedTileCount: number | null): string {
  return `Streaming visible tiles... (idle prefetch ${loadedCount.toLocaleString()}/${
    expectedTileCount?.toLocaleString() ?? "?"
  })`;
}
