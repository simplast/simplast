import { useCallback } from "react";
import type * as THREE from "three";
import {
  attachMainCamera,
  createConfiguredTilesRenderer,
  createPrefetchCamera,
} from "./createTilesRenderer";
import { fetchTileStats } from "./fetchTileStats";
import { normalizeTileMaterials } from "./materials";
import { getStatsPath, getTilesetPath } from "./paths";
import { applyZUpRotation } from "./tilesetGroup";
import { disposeTilesRenderer } from "./tilesRendererUtils";
import type { TilesRefs } from "./tilesRefs";
import type { TileStats, TilesLoadSettings } from "./types";

type UseTilesLoadOptions = {
  jobName: string;
  applyZUpCorrection: boolean;
  settings: TilesLoadSettings;
  refs: TilesRefs;
  setLoading: (loading: boolean) => void;
  setError: (error: string | null) => void;
  setStatus: (status: string | null) => void;
  setLoadedTileCount: (count: number) => void;
  setTileStats: (stats: TileStats | null) => void;
  setRuntimeStats: (stats: null) => void;
};

export function useTilesLoad({
  jobName,
  applyZUpCorrection,
  settings,
  refs,
  setLoading,
  setError,
  setStatus,
  setLoadedTileCount,
  setTileStats,
  setRuntimeStats,
}: UseTilesLoadOptions) {
  const handleLoad = useCallback(async () => {
    if (!refs.sceneRef.current || !refs.cameraRef.current || !refs.controlsRef.current) return;

    setLoading(true);
    setError(null);
    setStatus("Initializing 3D Tiles stream...");
    setLoadedTileCount(0);
    setTileStats(null);
    setRuntimeStats(null);
    refs.loadedUrisRef.current = new Set<string>();
    refs.downloadedBytesRef.current = 0;
    refs.expectedTileCountRef.current = null;
    refs.prefetchStateRef.current = { step: 0, idleFrameCount: 0 };
    refs.needsRenderRef.current = true;

    const tilesetPath = getTilesetPath(jobName);
    const statsPath = getStatsPath(jobName);

    try {
      if (!tilesetPath) throw new Error("Please provide an output folder name.");

      const stats = await fetchTileStats(statsPath);
      setTileStats(stats);
      refs.expectedTileCountRef.current = stats?.tile_summary?.count ?? null;

      const tilesRenderer = createConfiguredTilesRenderer(tilesetPath, settings);
      const renderer = refs.rendererRef.current!;
      const camera = refs.cameraRef.current;
      attachMainCamera(tilesRenderer, camera, renderer);
      refs.prefetchCameraRef.current = createPrefetchCamera(camera);

      const onLoadStart = () => {
        setStatus("Streaming visible tiles...");
        refs.needsFitRef.current = true;
      };
      const onLoadModel = (event: {
        scene: THREE.Object3D;
        url: string;
        tile?: { extras?: { byteSize?: number } };
      } & object) => {
        normalizeTileMaterials(event.scene, { forceDoubleSided: settings.forceDoubleSidedMaterials });
        refs.loadedUrisRef.current.add(event.url);
        setLoadedTileCount(refs.loadedUrisRef.current.size);
        const sceneByteLength = (event.scene as THREE.Object3D & { userData?: { byteLength?: number } })
          .userData?.byteLength;
        const byteSize = Number(sceneByteLength ?? event.tile?.extras?.byteSize ?? 0);
        if (Number.isFinite(byteSize) && byteSize > 0) {
          refs.downloadedBytesRef.current += byteSize;
        }
        if (
          refs.expectedTileCountRef.current !== null &&
          refs.loadedUrisRef.current.size >= refs.expectedTileCountRef.current
        ) {
          setStatus(`Tiles ready (${refs.loadedUrisRef.current.size.toLocaleString()} loaded)`);
        }
        refs.needsRenderRef.current = true;
      };
      const onDisposeModel = () => {
        refs.needsRenderRef.current = true;
      };
      const onLoadEnd = () => {
        refs.needsRenderRef.current = true;
        setStatus(`Tiles ready (${refs.loadedUrisRef.current.size.toLocaleString()} loaded)`);
      };
      const onLoadError = (event: { error?: Error }) =>
        setError(event.error?.message ?? "Tile load failed");
      tilesRenderer.addEventListener("tiles-load-start", onLoadStart);
      tilesRenderer.addEventListener("load-model", onLoadModel as (e: object) => void);
      tilesRenderer.addEventListener("dispose-model", onDisposeModel);
      tilesRenderer.addEventListener("tiles-load-end", onLoadEnd);
      tilesRenderer.addEventListener("load-error", onLoadError as (e: object) => void);

      const scene = refs.sceneRef.current;
      if (refs.tilesRendererRef.current && scene) {
        disposeTilesRenderer(scene, refs.tilesRendererRef.current, refs.prefetchCameraRef.current);
        refs.prefetchCameraRef.current = null;
      }

      refs.tilesRendererRef.current = tilesRenderer;
      scene!.add(tilesRenderer.group);
      applyZUpRotation(tilesRenderer, applyZUpCorrection);
      refs.needsRenderRef.current = true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load tileset");
    } finally {
      setLoading(false);
    }
  }, [
    jobName,
    applyZUpCorrection,
    settings,
    refs,
    setLoading,
    setError,
    setStatus,
    setLoadedTileCount,
    setTileStats,
    setRuntimeStats,
  ]);

  const requestCameraFit = useCallback(() => {
    refs.needsFitRef.current = true;
    refs.needsRenderRef.current = true;
  }, [refs]);

  const applyRotation = useCallback(
    (applyZUp: boolean) => {
      const tiles = refs.tilesRendererRef.current;
      if (!tiles) return;
      applyZUpRotation(tiles, applyZUp);
      refs.needsFitRef.current = true;
      refs.needsRenderRef.current = true;
    },
    [refs],
  );

  const applyDisplayActiveTiles = useCallback(
    (checked: boolean) => {
      if (refs.tilesRendererRef.current) {
        refs.tilesRendererRef.current.displayActiveTiles = checked;
        refs.needsRenderRef.current = true;
      }
    },
    [refs],
  );

  const applyForceDoubleSidedMaterials = useCallback(
    (checked: boolean) => {
      const tiles = refs.tilesRendererRef.current;
      if (tiles) normalizeTileMaterials(tiles.group, { forceDoubleSided: checked });
      refs.needsRenderRef.current = true;
    },
    [refs],
  );

  return {
    handleLoad,
    requestCameraFit,
    applyRotation,
    applyDisplayActiveTiles,
    applyForceDoubleSidedMaterials,
  };
}
