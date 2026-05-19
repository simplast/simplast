import type * as THREE from "three";
import { TilesRenderer } from "3d-tiles-renderer";
import { DEFAULT_MAX_DEPTH } from "./constants";
import { configureTilesLoadingManager } from "./gltfLoaderSetup";
import type { TilesLoadSettings } from "./types";

export function createConfiguredTilesRenderer(
  tilesetPath: string,
  settings: TilesLoadSettings,
): TilesRenderer {
  const tilesRenderer = new TilesRenderer(tilesetPath);
  configureTilesLoadingManager(tilesRenderer.manager);
  tilesRenderer.errorTarget = settings.errorTarget;
  tilesRenderer.maxDepth = settings.maxDepth ?? DEFAULT_MAX_DEPTH;
  tilesRenderer.parseQueue.maxJobs = settings.parseQueueLimit;
  tilesRenderer.downloadQueue.maxJobs = settings.parseQueueLimit;
  tilesRenderer.displayActiveTiles = settings.displayActiveTiles;
  const lru = tilesRenderer.lruCache as unknown as { maxSize?: number };
  if (lru) lru.maxSize = Math.min(Number(lru.maxSize ?? 400), 400);
  return tilesRenderer;
}

/** Only the interactive camera is registered — a second camera doubles visible tiles. */
export function attachMainCamera(
  tiles: TilesRenderer,
  camera: THREE.PerspectiveCamera,
  renderer: THREE.WebGLRenderer,
) {
  tiles.setCamera(camera);
  tiles.setResolutionFromRenderer(camera, renderer);
}

export function createPrefetchCamera(camera: THREE.PerspectiveCamera): THREE.PerspectiveCamera {
  return camera.clone();
}
