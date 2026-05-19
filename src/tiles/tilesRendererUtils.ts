import type * as THREE from "three";
import type { TilesRenderer } from "3d-tiles-renderer";
import type { RuntimeRendererStats } from "./types";

export function getRuntimeRendererStats(tiles: TilesRenderer): RuntimeRendererStats {
  const raw = (tiles as TilesRenderer & { stats?: Partial<RuntimeRendererStats> }).stats;
  return {
    inFrustum: Number(raw?.inFrustum ?? 0),
    used: Number(raw?.used ?? 0),
    visible: Number(raw?.visible ?? 0),
    active: Number(raw?.active ?? 0),
    downloading: Number(raw?.downloading ?? 0),
    parsing: Number(raw?.parsing ?? 0),
  };
}

export function disposeTilesRenderer(
  scene: THREE.Scene,
  tiles: TilesRenderer | null,
  prefetchCamera: THREE.PerspectiveCamera | null,
): void {
  if (!tiles) return;
  const withDeleteCamera = tiles as TilesRenderer & { deleteCamera?: (camera: THREE.Camera) => void };
  if (prefetchCamera && withDeleteCamera.deleteCamera) {
    withDeleteCamera.deleteCamera(prefetchCamera);
  }
  scene.remove(tiles.group);
  tiles.dispose();
}
