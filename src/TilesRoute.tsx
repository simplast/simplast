import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { TilesRenderer } from "3d-tiles-renderer";
import { GLTFExtensionsPlugin } from "3d-tiles-renderer/plugins";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { useLocation } from "react-router-dom";

const CAMERA_MAX_DISTANCE = 800;

function disposeSceneContent(scene: THREE.Scene) {
  const toRemove: THREE.Object3D[] = [];
  scene.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry?.dispose();
    const mat = mesh.material;
    if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
    else mat?.dispose();
    toRemove.push(object);
  });
  for (const object of toRemove) object.parent?.remove(object);
}

function normalizeTileMaterials(
  root: THREE.Object3D,
  { forceDoubleSided = false }: { forceDoubleSided?: boolean } = {},
) {
  root.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    if (!("material" in mesh) || !mesh.material) return;

    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const material of materials) {
      if (!(material instanceof THREE.MeshStandardMaterial)) continue;
      // Generated BIM tiles do not provide IBL; metallic PBR looks too dark/black.
      material.metalness = 0;
      material.roughness = 1;
      // BIM exports often contain inconsistent winding; keep double-sided available.
      material.side = forceDoubleSided ? THREE.DoubleSide : THREE.FrontSide;
      material.needsUpdate = true;
    }
  });
}

type TileStats = {
  tile_summary?: {
    count?: number;
    total_mb?: number;
    median_mb?: number;
    p90_mb?: number;
    p95_mb?: number;
    max_mb?: number;
    histogram?: Record<string, number>;
  };
};

type RuntimeRendererStats = {
  inFrustum: number;
  used: number;
  visible: number;
  active: number;
  downloading: number;
  parsing: number;
};

function updateCameraClipPlanes(camera: THREE.PerspectiveCamera, controls: OrbitControls) {
  const distance = camera.position.distanceTo(controls.target);
  // Keep near plane coupled to interaction distance to preserve precision while still
  // allowing close-up interior navigation.
  const desiredNear = THREE.MathUtils.clamp(distance / 18, 0.03, 1.6);
  const desiredFar = THREE.MathUtils.clamp(Math.max(120, distance * 140), 120, 22000);
  if (Math.abs(camera.near - desiredNear) > 1e-4 || Math.abs(camera.far - desiredFar) > 1e-2) {
    camera.near = desiredNear;
    camera.far = desiredFar;
    camera.updateProjectionMatrix();
  }
}

function getRuntimeRendererStats(tiles: TilesRenderer): RuntimeRendererStats {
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

export default function TilesRoute() {
  const location = useLocation();
  const isManualTilesRoute = location.pathname === "/tiles";
  const previewRef = useRef<HTMLDivElement | null>(null);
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
  const idleFrameCountRef = useRef(0);
  const prefetchStepRef = useRef(0);
  const autoPrefetchWhenIdleRef = useRef(true);
  const hasAutoLoadedRef = useRef(false);

  const [jobName, setJobName] = useState("clean_td");
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadedTileCount, setLoadedTileCount] = useState(0);
  const [applyZUpCorrection, setApplyZUpCorrection] = useState(false);
  const [errorTarget, setErrorTarget] = useState(8);
  const [parseQueueLimit, setParseQueueLimit] = useState(4);
  const [displayActiveTiles, setDisplayActiveTiles] = useState(false);
  const [forceDoubleSidedMaterials, setForceDoubleSidedMaterials] = useState(true);
  const [loadSiblings, setLoadSiblings] = useState(false);
  const [autoPrefetchWhenIdle, setAutoPrefetchWhenIdle] = useState(false);
  autoPrefetchWhenIdleRef.current = autoPrefetchWhenIdle;
  const [tileStats, setTileStats] = useState<TileStats | null>(null);
  const [runtimeStats, setRuntimeStats] = useState<{
    inFrustum: number;
    used: number;
    visible: number;
    active: number;
    downloading: number;
    parsing: number;
    downloadedMB: number;
    cameraDistance: number;
    cameraNear: number;
    cameraFar: number;
    depthRangeRatio: number;
  } | null>(null);

  const disposeTilesRenderer = () => {
    const scene = sceneRef.current;
    const tiles = tilesRendererRef.current;
    if (!scene || !tiles) return;
    const prefetchCamera = prefetchCameraRef.current;
    const withDeleteCamera = tiles as TilesRenderer & { deleteCamera?: (camera: THREE.Camera) => void };
    if (prefetchCamera && withDeleteCamera.deleteCamera) {
      withDeleteCamera.deleteCamera(prefetchCamera);
    }
    prefetchCameraRef.current = null;
    scene.remove(tiles.group);
    tiles.dispose();
    tilesRendererRef.current = null;
  };

  const applyTilesRotation = (applyZUp: boolean) => {
    const tiles = tilesRendererRef.current;
    if (!tiles) return;
    tiles.group.rotation.x = applyZUp ? -Math.PI / 2 : 0;
    // The fit-to-bounds path uses the local-space sphere transformed by group.matrixWorld,
    // so any rotation toggle has to re-fit; otherwise the camera keeps looking at the
    // pre-rotation center while the model has moved.
    needsFitRef.current = true;
    needsRenderRef.current = true;
  };

  useEffect(() => {
    THREE.Cache.enabled = true;
    const container = previewRef.current;
    if (!container) return;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xb8d4eb);
    scene.add(new THREE.AmbientLight(0xffffff, 0.85));
    scene.add(new THREE.HemisphereLight(0xffffff, 0x9ca3af, 0.55));
    const keyLight = new THREE.DirectionalLight(0xffffff, 0.75);
    keyLight.position.set(20, 20, 10);
    scene.add(keyLight);
    const fillLight = new THREE.DirectionalLight(0xffffff, 0.45);
    fillLight.position.set(-20, 16, -12);
    scene.add(fillLight);
    scene.add(new THREE.GridHelper(80, 80, 0x94a3b8, 0xe2e8f0));

    const camera = new THREE.PerspectiveCamera(
      60,
      container.clientWidth / container.clientHeight,
      0.1,
      3000,
    );
    camera.position.set(12, 10, 12);

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      logarithmicDepthBuffer: false,
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.25));
    renderer.setSize(container.clientWidth, container.clientHeight);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.NoToneMapping;
    container.append(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = false;
    controls.zoomToCursor = true;
    controls.screenSpacePanning = false;
    controls.zoomSpeed = 1.8;
    controls.panSpeed = 1.4;
    controls.rotateSpeed = 0.9;
    controls.maxPolarAngle = Math.PI * 0.995;
    controls.minDistance = 0;
    controls.maxDistance = CAMERA_MAX_DISTANCE;
    // Real target is set when the tileset finishes fitting; an initial non-origin value
    // would otherwise make the very first orbit feel anchored at an arbitrary point.
    controls.target.set(0, 0, 0);
    const setInteractivePixelRatio = (active: boolean) => {
      renderer.setPixelRatio(Math.min(window.devicePixelRatio, active ? 0.9 : 1.25));
    };
    const onControlsChange = () => {
      needsRenderRef.current = true;
    };
    const onControlsStart = () => {
      needsRenderRef.current = true;
      setInteractivePixelRatio(true);
    };
    const onControlsEnd = () => {
      needsRenderRef.current = true;
      setInteractivePixelRatio(false);
    };
    controls.addEventListener("change", onControlsChange);
    controls.addEventListener("start", onControlsStart);
    controls.addEventListener("end", onControlsEnd);
    sceneRef.current = scene;
    cameraRef.current = camera;
    rendererRef.current = renderer;
    controlsRef.current = controls;

    const fitSphere = new THREE.Sphere();
    const fitBox = new THREE.Box3();
    let frame = 0;
    let lastStatsAt = 0;
    const tick = () => {
      controls.update();
      updateCameraClipPlanes(camera, controls);
      camera.updateMatrixWorld();

      const tiles = tilesRendererRef.current;
      if (tiles) {
        tiles.setCamera(camera);
        tiles.setResolutionFromRenderer(camera, renderer);
        const beforeStats = getRuntimeRendererStats(tiles);
        const beforeDownloadAndParse = beforeStats.downloading + beforeStats.parsing;
        tiles.update();
        const afterStats = getRuntimeRendererStats(tiles);
        const afterDownloadAndParse = afterStats.downloading + afterStats.parsing;
        if (beforeDownloadAndParse !== afterDownloadAndParse) {
          needsRenderRef.current = true;
        }

        // Keep tileset centered around world origin (official example behavior).
        if (tiles.getBoundingBox(fitBox)) {
          fitBox.getCenter(tiles.group.position);
          tiles.group.position.multiplyScalar(-1);
        } else if (tiles.getBoundingSphere(fitSphere)) {
          tiles.group.position.copy(fitSphere.center);
          tiles.group.position.multiplyScalar(-1);
        }

        if (needsFitRef.current) {
          // Fit is now manual-only (Reset camera), not auto-triggered by initial streamed tiles.
          let fitted = false;
          if (tiles.getBoundingSphere(fitSphere)) {
            const radius = Math.max(1, fitSphere.radius);
            const distance = Math.max(8, Math.min(CAMERA_MAX_DISTANCE, radius * 2.4));
            camera.position.set(distance, distance * 0.45, distance);
            controls.target.set(0, 0, 0);
            controls.update();
            updateCameraClipPlanes(camera, controls);
            fitted = true;
          }
          if (fitted) {
            needsRenderRef.current = true;
            needsFitRef.current = false;
          }
        }

        if (autoPrefetchWhenIdleRef.current && prefetchCameraRef.current) {
          const expectedTileCount = expectedTileCountRef.current;
          const isComplete = expectedTileCount !== null && loadedUrisRef.current.size >= expectedTileCount;
          if (isComplete) {
            idleFrameCountRef.current = 0;
          } else if (afterStats.downloading === 0 && afterStats.parsing === 0) {
            idleFrameCountRef.current += 1;
            if (idleFrameCountRef.current >= 45) {
              const prefetchCamera = prefetchCameraRef.current;
              const target = controls.target;
              const elevationBands = [0.2, 0.45, 0.65];
              const step = prefetchStepRef.current;
              const azimuth = ((step % 16) / 16) * Math.PI * 2;
              const elevation = elevationBands[Math.floor(step / 16) % elevationBands.length];
              const distanceScale = 1.3 + Math.floor(step / (16 * elevationBands.length)) * 0.35;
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
              prefetchStepRef.current += 1;
              idleFrameCountRef.current = 0;
              setStatus(
                `Streaming visible tiles... (idle prefetch ${loadedUrisRef.current.size.toLocaleString()}/${
                  expectedTileCount?.toLocaleString() ?? "?"
                })`,
              );
              needsRenderRef.current = true;
            }
          } else {
            idleFrameCountRef.current = 0;
          }
        }

        const now = performance.now();
        if (now - lastStatsAt > 200) {
          const dist = camera.position.distanceTo(controls.target);
          const rendererStats = getRuntimeRendererStats(tiles);
          setRuntimeStats({
            inFrustum: rendererStats.inFrustum,
            used: rendererStats.used,
            visible: rendererStats.visible,
            active: rendererStats.active,
            downloading: rendererStats.downloading,
            parsing: rendererStats.parsing,
            downloadedMB: downloadedBytesRef.current / (1024 * 1024),
            cameraDistance: dist,
            cameraNear: camera.near,
            cameraFar: camera.far,
            depthRangeRatio: camera.far / Math.max(camera.near, 1e-6),
          });
          lastStatsAt = now;
        }
      }

      if (needsRenderRef.current) {
        renderer.render(scene, camera);
        needsRenderRef.current = false;
      }
      frame = window.requestAnimationFrame(tick);
    };

    const onResize = () => {
      if (!previewRef.current || !rendererRef.current || !cameraRef.current) return;
      const { clientWidth, clientHeight } = previewRef.current;
      rendererRef.current.setSize(clientWidth, clientHeight, false);
      cameraRef.current.aspect = clientWidth / clientHeight;
      cameraRef.current.updateProjectionMatrix();
      needsRenderRef.current = true;
    };

    window.addEventListener("resize", onResize);
    frame = window.requestAnimationFrame(tick);

    return () => {
      window.removeEventListener("resize", onResize);
      window.cancelAnimationFrame(frame);
      disposeTilesRenderer();
      disposeSceneContent(scene);
      controls.removeEventListener("change", onControlsChange);
      controls.removeEventListener("start", onControlsStart);
      controls.removeEventListener("end", onControlsEnd);
      controls.dispose();
      renderer.dispose();
      if (container.contains(renderer.domElement)) container.removeChild(renderer.domElement);
    };
  }, []);

  const tilesetPath = useMemo(() => {
    const name = jobName.trim();
    if (!name) return "";
    return `/outputs/${name}/tileset.json`;
  }, [jobName]);

  const statsPath = useMemo(() => {
    const name = jobName.trim();
    if (!name) return "";
    return `/outputs/${name}/stats.json`;
  }, [jobName]);

  const loadTileStats = async (): Promise<TileStats | null> => {
    if (!statsPath) {
      setTileStats(null);
      return null;
    }
    try {
      const response = await fetch(statsPath, { cache: "no-cache" });
      if (!response.ok) {
        setTileStats(null);
        return null;
      }
      const parsed = (await response.json()) as TileStats;
      setTileStats(parsed);
      return parsed;
    } catch {
      setTileStats(null);
      return null;
    }
  };

  const handleLoad = async () => {
    if (!sceneRef.current || !cameraRef.current || !controlsRef.current) return;
    setLoading(true);
    setError(null);
    setStatus("Initializing 3D Tiles stream...");
    setLoadedTileCount(0);
    setTileStats(null);
    setRuntimeStats(null);
    loadedUrisRef.current = new Set<string>();
    downloadedBytesRef.current = 0;
    expectedTileCountRef.current = null;
    idleFrameCountRef.current = 0;
    prefetchStepRef.current = 0;
    needsRenderRef.current = true;

    try {
      if (!tilesetPath) throw new Error("Please provide an output folder name.");
      const stats = await loadTileStats();
      expectedTileCountRef.current = stats?.tile_summary?.count ?? null;
      const tilesRenderer = new TilesRenderer(tilesetPath);
      tilesRenderer.registerPlugin(
        new GLTFExtensionsPlugin({
          metadata: false,
          rtc: false,
          meshoptDecoder: MeshoptDecoder,
        }),
      );
      tilesRenderer.errorTarget = errorTarget;
      tilesRenderer.loadSiblings = loadSiblings;
      tilesRenderer.parseQueue.maxJobs = parseQueueLimit;
      tilesRenderer.downloadQueue.maxJobs = parseQueueLimit;
      tilesRenderer.displayActiveTiles = displayActiveTiles;
      const lru = (tilesRenderer as TilesRenderer & { lruCache?: { maxSize?: number } }).lruCache;
      if (lru) lru.maxSize = Math.max(lru.maxSize ?? 0, 3000);
      tilesRenderer.setCamera(cameraRef.current);
      tilesRenderer.setResolutionFromRenderer(cameraRef.current, rendererRef.current!);
      const prefetchCamera = cameraRef.current.clone();
      prefetchCameraRef.current = prefetchCamera;
      tilesRenderer.setCamera(prefetchCamera);
      tilesRenderer.setResolutionFromRenderer(prefetchCamera, rendererRef.current!);

      const onLoadStart = () => setStatus("Streaming visible tiles...");
      const onLoadModel = (event: { scene: THREE.Object3D; url: string; tile?: { extras?: { byteSize?: number } } }) => {
        normalizeTileMaterials(event.scene, { forceDoubleSided: forceDoubleSidedMaterials });
        loadedUrisRef.current.add(event.url);
        setLoadedTileCount(loadedUrisRef.current.size);
        const sceneByteLength = (event.scene as THREE.Object3D & { userData?: { byteLength?: number } }).userData?.byteLength;
        const byteSize = Number(
          sceneByteLength ?? event.tile?.extras?.byteSize ?? 0,
        );
        if (Number.isFinite(byteSize) && byteSize > 0) {
          downloadedBytesRef.current += byteSize;
        }
        if (expectedTileCountRef.current !== null && loadedUrisRef.current.size >= expectedTileCountRef.current) {
          setStatus(`Tiles ready (${loadedUrisRef.current.size.toLocaleString()} loaded)`);
        }
        needsRenderRef.current = true;
      };
      const onDisposeModel = () => {
        needsRenderRef.current = true;
      };
      const onLoadEnd = () =>
        setStatus(`Tiles ready (${loadedUrisRef.current.size.toLocaleString()} loaded)`);
      const onLoadError = (event: { error: Error }) =>
        setError(event.error?.message ?? "Tile load failed");
      const onLoadRootTileset = () => {
        needsFitRef.current = true;
        needsRenderRef.current = true;
      };

      tilesRenderer.addEventListener("load-root-tileset", onLoadRootTileset);
      tilesRenderer.addEventListener("tiles-load-start", onLoadStart);
      tilesRenderer.addEventListener("load-model", onLoadModel);
      tilesRenderer.addEventListener("dispose-model", onDisposeModel);
      tilesRenderer.addEventListener("tiles-load-end", onLoadEnd);
      tilesRenderer.addEventListener("load-error", onLoadError);

      disposeTilesRenderer();
      tilesRendererRef.current = tilesRenderer;
      sceneRef.current.add(tilesRenderer.group);
      applyTilesRotation(applyZUpCorrection);
      needsRenderRef.current = true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load tileset");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (hasAutoLoadedRef.current) return;
    if (isManualTilesRoute) return;
    if (!sceneRef.current || !cameraRef.current || !controlsRef.current) return;
    hasAutoLoadedRef.current = true;
    void handleLoad();
  }, [isManualTilesRoute]);

  return (
    <main className="page page-3d">
      <div ref={previewRef} className="preview preview-fullscreen" />
      <section
        className={`floating-panel floating-panel-compact${isManualTilesRoute ? "" : " tiles-debug-panel-hidden"}`}
      >
        <label className="picker picker-inline">
          <input
            type="text"
            value={jobName}
            onChange={(event) => setJobName(event.target.value)}
            placeholder="td"
            disabled={loading}
          />
        </label>
        <label className="inline-option">
          <input
            type="checkbox"
            checked={applyZUpCorrection}
            onChange={(event) => {
              const checked = event.target.checked;
              setApplyZUpCorrection(checked);
              applyTilesRotation(checked);
            }}
            disabled={loading}
          />
          <span>Apply Z-up to Y-up correction</span>
        </label>
        <label className="picker picker-inline">
          <span className="inline-note">Error target</span>
          <input
            type="number"
            min="1"
            max="64"
            value={errorTarget}
            onChange={(event) => setErrorTarget(Number(event.target.value) || 8)}
            disabled={loading}
          />
        </label>
        <label className="picker picker-inline">
          <span className="inline-note">Max jobs</span>
          <input
            type="number"
            min="1"
            max="64"
            value={parseQueueLimit}
            onChange={(event) => setParseQueueLimit(Math.max(1, Number(event.target.value) || 4))}
            disabled={loading}
          />
        </label>
        <label className="inline-option">
          <input
            type="checkbox"
            checked={loadSiblings}
            onChange={(event) => setLoadSiblings(event.target.checked)}
            disabled={loading}
          />
          <span>Load sibling tiles</span>
        </label>
        <label className="inline-option">
          <input
            type="checkbox"
            checked={autoPrefetchWhenIdle}
            onChange={(event) => setAutoPrefetchWhenIdle(event.target.checked)}
            disabled={loading}
          />
          <span>Auto prefetch when idle</span>
        </label>
        <label className="inline-option">
          <input
            type="checkbox"
            checked={displayActiveTiles}
            onChange={(event) => {
              const checked = event.target.checked;
              setDisplayActiveTiles(checked);
              if (tilesRendererRef.current) {
                tilesRendererRef.current.displayActiveTiles = checked;
                needsRenderRef.current = true;
              }
            }}
            disabled={loading}
          />
          <span>Display active tiles (debug)</span>
        </label>
        <label className="inline-option">
          <input
            type="checkbox"
            checked={forceDoubleSidedMaterials}
            onChange={(event) => {
              const checked = event.target.checked;
              setForceDoubleSidedMaterials(checked);
              const tiles = tilesRendererRef.current;
              if (tiles) normalizeTileMaterials(tiles.group, { forceDoubleSided: checked });
              needsRenderRef.current = true;
            }}
            disabled={loading}
          />
          <span>Force double-sided materials (debug)</span>
        </label>
        <button
          type="button"
          className="action"
          onClick={() => {
            needsFitRef.current = true;
            needsRenderRef.current = true;
          }}
          disabled={loading}
        >
          Reset camera
        </button>
        <button type="button" className="action" onClick={handleLoad} disabled={loading}>
          {loading ? "Loading..." : "Load Tileset"}
        </button>
        {status ? <p className="inline-note">{status}</p> : null}
        {loadedTileCount > 0 ? (
          <p className="inline-note">{`Loaded ${loadedTileCount.toLocaleString()} files`}</p>
        ) : null}
        {tileStats?.tile_summary ? (
          <p className="inline-note">
            {`Tiles ${tileStats.tile_summary.count?.toLocaleString() ?? "?"}, total ${
              tileStats.tile_summary.total_mb ?? "?"
            } MB, median ${tileStats.tile_summary.median_mb ?? "?"} MB, max ${
              tileStats.tile_summary.max_mb ?? "?"
            } MB`}
          </p>
        ) : null}
        {runtimeStats ? (
          <details className="metrics">
            <summary>Renderer stats</summary>
            <ul>
              <li>{`Frustum: ${runtimeStats.inFrustum} / used: ${runtimeStats.used} / visible: ${runtimeStats.visible}`}</li>
              <li>{`Active: ${runtimeStats.active} / downloading: ${runtimeStats.downloading} / parsing: ${runtimeStats.parsing}`}</li>
              <li>{`Downloaded: ${runtimeStats.downloadedMB.toFixed(1)} MB`}</li>
              <li>{`Camera distance: ${runtimeStats.cameraDistance.toFixed(1)}`}</li>
              <li>{`Near/Far: ${runtimeStats.cameraNear.toFixed(3)} / ${runtimeStats.cameraFar.toFixed(1)} (x${runtimeStats.depthRangeRatio.toFixed(0)})`}</li>
            </ul>
          </details>
        ) : null}
        {error ? <p className="error inline-note">{error}</p> : null}
      </section>
    </main>
  );
}
