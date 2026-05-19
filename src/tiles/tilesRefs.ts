import { useRef, type MutableRefObject, type RefObject } from "react";
import type * as THREE from "three";
import type { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { TilesRenderer } from "3d-tiles-renderer";
import type { IdlePrefetchState } from "./idlePrefetch";

export type TilesRefs = {
  sceneRef: RefObject<THREE.Scene | null>;
  cameraRef: RefObject<THREE.PerspectiveCamera | null>;
  prefetchCameraRef: RefObject<THREE.PerspectiveCamera | null>;
  rendererRef: RefObject<THREE.WebGLRenderer | null>;
  controlsRef: RefObject<OrbitControls | null>;
  tilesRendererRef: MutableRefObject<TilesRenderer | null>;
  needsFitRef: MutableRefObject<boolean>;
  needsRenderRef: MutableRefObject<boolean>;
  loadedUrisRef: MutableRefObject<Set<string>>;
  downloadedBytesRef: MutableRefObject<number>;
  expectedTileCountRef: MutableRefObject<number | null>;
  prefetchStateRef: MutableRefObject<IdlePrefetchState>;
  autoPrefetchWhenIdleRef: MutableRefObject<boolean>;
};

/** Stable ref bundle for viewer + loader (avoids re-mounting the WebGL loop). */
export function useTilesRefs(): TilesRefs {
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const prefetchCameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const tilesRendererRef = useRef<TilesRenderer | null>(null);
  const needsFitRef = useRef(false);
  const needsRenderRef = useRef(true);
  const loadedUrisRef = useRef<Set<string>>(new Set());
  const downloadedBytesRef = useRef(0);
  const expectedTileCountRef = useRef<number | null>(null);
  const prefetchStateRef = useRef<IdlePrefetchState>({ step: 0, idleFrameCount: 0 });
  const autoPrefetchWhenIdleRef = useRef(false);
  const bundleRef = useRef<TilesRefs | null>(null);
  if (!bundleRef.current) {
    bundleRef.current = {
      sceneRef,
      cameraRef,
      prefetchCameraRef,
      rendererRef,
      controlsRef,
      tilesRendererRef,
      needsFitRef,
      needsRenderRef,
      loadedUrisRef,
      downloadedBytesRef,
      expectedTileCountRef,
      prefetchStateRef,
      autoPrefetchWhenIdleRef,
    };
  }
  return bundleRef.current;
}
