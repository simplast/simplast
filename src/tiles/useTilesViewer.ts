import { useEffect, type RefObject } from "react";
import * as THREE from "three";
import { updateCameraClipPlanes, setDefaultCameraView } from "./camera";
import { formatIdlePrefetchStatus, runIdlePrefetchStep } from "./idlePrefetch";
import { disposeSceneContent } from "./sceneDispose";
import { centerTilesetGroup } from "./tilesetGroup";
import { getRuntimeRendererStats, disposeTilesRenderer } from "./tilesRendererUtils";
import { bindControlsRenderHints, createTilesViewerScene } from "./viewerScene";
import { buildRuntimeDisplayStats } from "./runtimeStats";
import type { TilesRefs } from "./tilesRefs";
import type { RuntimeDisplayStats } from "./types";

type UseTilesViewerOptions = {
  previewRef: RefObject<HTMLDivElement | null>;
  refs: TilesRefs;
  onRuntimeStats: (stats: RuntimeDisplayStats) => void;
  onPrefetchStatus: (status: string) => void;
};

export function useTilesViewer({
  previewRef,
  refs,
  onRuntimeStats,
  onPrefetchStatus,
}: UseTilesViewerOptions) {
  useEffect(() => {
    THREE.Cache.enabled = true;
    const container = previewRef.current;
    if (!container) return;

    const { scene, camera, renderer, controls } = createTilesViewerScene(container);
    setDefaultCameraView(camera, controls);
    refs.sceneRef.current = scene;
    refs.cameraRef.current = camera;
    refs.rendererRef.current = renderer;
    refs.controlsRef.current = controls;

    const unbindControls = bindControlsRenderHints(controls, renderer, () => {
      refs.needsRenderRef.current = true;
    });

    const fitSphere = new THREE.Sphere();
    const fitBox = new THREE.Box3();
    let frame = 0;
    let lastStatsAt = 0;

    const tick = () => {
      controls.update();
      updateCameraClipPlanes(camera, controls);
      camera.updateMatrixWorld();

      const tiles = refs.tilesRendererRef.current;
      if (tiles) {
        tiles.setCamera(camera);
        tiles.setResolutionFromRenderer(camera, renderer);
        const beforeStats = getRuntimeRendererStats(tiles);
        const beforeDownloadAndParse = beforeStats.downloading + beforeStats.parsing;
        tiles.update();
        const afterStats = getRuntimeRendererStats(tiles);
        if (beforeDownloadAndParse !== afterStats.downloading + afterStats.parsing) {
          refs.needsRenderRef.current = true;
        }

        centerTilesetGroup(tiles, fitBox, fitSphere);

        if (refs.needsFitRef.current) {
          setDefaultCameraView(camera, controls);
          refs.needsRenderRef.current = true;
          refs.needsFitRef.current = false;
        }

        if (refs.autoPrefetchWhenIdleRef.current && refs.prefetchCameraRef.current) {
          const didPrefetch = runIdlePrefetchStep({
            tiles,
            camera,
            prefetchCamera: refs.prefetchCameraRef.current,
            controls,
            renderer,
            state: refs.prefetchStateRef.current,
            loadedCount: refs.loadedUrisRef.current.size,
            expectedTileCount: refs.expectedTileCountRef.current,
            isDownloadIdle: afterStats.downloading === 0 && afterStats.parsing === 0,
          });
          if (didPrefetch) {
            onPrefetchStatus(
              formatIdlePrefetchStatus(
                refs.loadedUrisRef.current.size,
                refs.expectedTileCountRef.current,
              ),
            );
            refs.needsRenderRef.current = true;
          }
        }

        const now = performance.now();
        if (now - lastStatsAt > 200) {
          onRuntimeStats(
            buildRuntimeDisplayStats(
              getRuntimeRendererStats(tiles),
              camera,
              controls,
              refs.downloadedBytesRef.current,
            ),
          );
          lastStatsAt = now;
        }
      }

      if (refs.needsRenderRef.current) {
        renderer.render(scene, camera);
        refs.needsRenderRef.current = false;
      }
      frame = window.requestAnimationFrame(tick);
    };

    const onResize = () => {
      if (!previewRef.current || !refs.rendererRef.current || !refs.cameraRef.current) return;
      const { clientWidth, clientHeight } = previewRef.current;
      refs.rendererRef.current.setSize(clientWidth, clientHeight, false);
      refs.cameraRef.current.aspect = clientWidth / clientHeight;
      refs.cameraRef.current.updateProjectionMatrix();
      refs.needsRenderRef.current = true;
    };

    window.addEventListener("resize", onResize);
    frame = window.requestAnimationFrame(tick);

    return () => {
      window.removeEventListener("resize", onResize);
      window.cancelAnimationFrame(frame);
      const tiles = refs.tilesRendererRef.current;
      if (tiles) {
        disposeTilesRenderer(scene, tiles, refs.prefetchCameraRef.current);
        refs.tilesRendererRef.current = null;
        refs.prefetchCameraRef.current = null;
      }
      disposeSceneContent(scene);
      unbindControls();
      controls.dispose();
      renderer.dispose();
      if (container.contains(renderer.domElement)) container.removeChild(renderer.domElement);
      refs.sceneRef.current = null;
      refs.cameraRef.current = null;
      refs.rendererRef.current = null;
      refs.controlsRef.current = null;
    };
    // refs bundle is stable (see useTilesRefs); callbacks may change without remounting GL.
  }, [previewRef, onRuntimeStats, onPrefetchStatus]);
}
