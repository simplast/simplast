import { useEffect, useRef, useState, type ChangeEvent } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";

type ParseResult = {
  fileName: string;
  fileSizeMB: string;
  fileSizeMBValue: number;
  totalEntitiesText: string;
  projectName?: string;
  storeys: Array<{ id: number; name: string }>;
  storeyNames: string[];
};

type WorkerGeometryPayload = {
  geometryId: number;
  positions: Float32Array;
  normals: Float32Array | null;
  indices: Uint32Array;
  bboxMin: [number, number, number];
  bboxMax: [number, number, number];
};

type WorkerPlacementPayload = {
  geometryId: number;
  color: [number, number, number, number];
  matrix: number[];
};

type WorkerResponse =
  | {
      requestId: number;
      type: "progress";
      message: string;
      done?: number;
      total?: number;
    }
  | {
      requestId: number;
      type: "open-complete";
      result: ParseResult;
      defaultStoreyID: number | null;
    }
  | {
      requestId: number;
      type: "preview-batch";
      geometries: WorkerGeometryPayload[];
      placements: WorkerPlacementPayload[];
    }
  | {
      requestId: number;
      type: "preview-complete";
    }
  | {
      requestId: number;
      type: "error";
      message: string;
    };

type BuildResult = {
  object: THREE.Object3D;
  bounds: THREE.Box3;
};

type InstanceBucket = {
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
  matrices: THREE.Matrix4[];
};

const LARGE_FILE_MB = 300;
const LARGE_FILE_PREVIEW_ELEMENT_LIMIT = 200000;
const MAX_PIXEL_RATIO = 1.25;
const INTERACTION_PIXEL_RATIO = 0.75;

function disposeObject3D(root: THREE.Object3D) {
  const disposedGeometries = new Set<THREE.BufferGeometry>();
  root.traverse((child) => {
    const maybeMesh = child as THREE.Mesh | THREE.InstancedMesh;
    if (!maybeMesh.isMesh) return;
    const geometry = maybeMesh.geometry;
    if (geometry && !disposedGeometries.has(geometry)) {
      geometry.dispose();
      disposedGeometries.add(geometry);
    }
  });
}

function disposeMaterialPool(pool: Map<string, THREE.Material>) {
  for (const material of pool.values()) material.dispose();
  pool.clear();
}

function createMaterialKey(color: [number, number, number, number]) {
  return [
    color[0].toFixed(3),
    color[1].toFixed(3),
    color[2].toFixed(3),
    color[3].toFixed(3),
  ].join("|");
}

function getOrCreateMaterial(
  materialPool: Map<string, THREE.Material>,
  color: [number, number, number, number],
) {
  const key = createMaterialKey(color);
  const existing = materialPool.get(key);
  if (existing) return existing;
  const opacity = Math.max(0.03, Math.min(1, color[3]));
  const transparent = opacity < 0.999;
  const material = new THREE.MeshLambertMaterial({
    color: new THREE.Color(color[0], color[1], color[2]),
    opacity,
    transparent,
    // Thin elements (e.g. glazing) are often single planes and need both sides.
    side: transparent ? THREE.DoubleSide : THREE.FrontSide,
    // Avoid transparent surfaces incorrectly hiding each other.
    depthWrite: !transparent,
  });
  materialPool.set(key, material);
  return material;
}

function buildModelFromPayload(
  geometries: Map<number, WorkerGeometryPayload>,
  placements: WorkerPlacementPayload[],
  materialPool: Map<string, THREE.Material>,
): BuildResult {
  const group = new THREE.Group();
  const bounds = new THREE.Box3();
  const transform = new THREE.Matrix4();
  const transformedBounds = new THREE.Box3();
  let hasBounds = false;

  const geometryCache = new Map<number, THREE.BufferGeometry>();
  for (const [id, payload] of geometries.entries()) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(payload.positions, 3));
    geometry.setIndex(new THREE.BufferAttribute(payload.indices, 1));
    if (payload.normals) {
      geometry.setAttribute("normal", new THREE.BufferAttribute(payload.normals, 3));
    } else {
      geometry.computeVertexNormals();
    }
    geometry.boundingBox = new THREE.Box3(
      new THREE.Vector3(...payload.bboxMin),
      new THREE.Vector3(...payload.bboxMax),
    );
    geometryCache.set(id, geometry);
  }

  const buckets = new Map<string, InstanceBucket>();
  for (const placement of placements) {
    const geometry = geometryCache.get(placement.geometryId);
    if (!geometry) continue;
    if (geometry.boundingBox) {
      transform.fromArray(placement.matrix);
      transformedBounds.copy(geometry.boundingBox).applyMatrix4(transform);
      bounds.union(transformedBounds);
      hasBounds = true;
    }
    const material = getOrCreateMaterial(materialPool, placement.color);
    const bucketKey = `${placement.geometryId}|${createMaterialKey(placement.color)}`;
    let bucket = buckets.get(bucketKey);
    if (!bucket) {
      bucket = { geometry, material, matrices: [] };
      buckets.set(bucketKey, bucket);
    }
    bucket.matrices.push(new THREE.Matrix4().fromArray(placement.matrix));
  }

  for (const bucket of buckets.values()) {
    const instanced = new THREE.InstancedMesh(
      bucket.geometry,
      bucket.material,
      bucket.matrices.length,
    );
    instanced.matrixAutoUpdate = false;
    for (let i = 0; i < bucket.matrices.length; i += 1) {
      instanced.setMatrixAt(i, bucket.matrices[i]);
    }
    instanced.instanceMatrix.needsUpdate = true;
    group.add(instanced);
  }

  return {
    object: group,
    bounds: hasBounds
      ? bounds
      : new THREE.Box3(
          new THREE.Vector3(-5, -5, -5),
          new THREE.Vector3(5, 5, 5),
        ),
  };
}

export default function App() {
  const [loading, setLoading] = useState(false);
  const [loadingDetail, setLoadingDetail] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ParseResult | null>(null);
  const [renderModeText, setRenderModeText] = useState<string | null>(null);
  const [selectedStoreyValue, setSelectedStoreyValue] = useState<string>("all");
  const [fullModelMode, setFullModelMode] = useState(false);

  const previewRef = useRef<HTMLDivElement | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const requestRenderRef = useRef<() => void>(() => {});
  const activeModelRef = useRef<THREE.Object3D | null>(null);
  const activeMaterialPoolRef = useRef<Map<string, THREE.Material>>(new Map());
  const workerRef = useRef<Worker | null>(null);
  const requestIDRef = useRef(1);

  useEffect(() => {
    workerRef.current = new Worker(new URL("./ifc.worker.ts", import.meta.url), {
      type: "module",
    });
    return () => {
      workerRef.current?.postMessage({ type: "dispose-model" });
      workerRef.current?.terminate();
      workerRef.current = null;
    };
  }, []);

  useEffect(() => {
    const container = previewRef.current;
    if (!container) return;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xf8fafc);
    const camera = new THREE.PerspectiveCamera(
      60,
      container.clientWidth / container.clientHeight,
      0.1,
      3000,
    );
    camera.position.set(12, 10, 12);

    const renderer = new THREE.WebGLRenderer({ antialias: true });
    const basePixelRatio = Math.min(window.devicePixelRatio, MAX_PIXEL_RATIO);
    const interactionPixelRatio = Math.min(basePixelRatio, INTERACTION_PIXEL_RATIO);
    renderer.setPixelRatio(basePixelRatio);
    renderer.setSize(container.clientWidth, container.clientHeight);
    container.append(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = false;
    controls.zoomToCursor = true;
    controls.target.set(0, 2, 0);

    scene.add(new THREE.AmbientLight(0xffffff, 0.8));
    const keyLight = new THREE.DirectionalLight(0xffffff, 0.7);
    keyLight.position.set(20, 20, 10);
    scene.add(keyLight);
    scene.add(new THREE.GridHelper(60, 60, 0x94a3b8, 0xe2e8f0));

    sceneRef.current = scene;
    cameraRef.current = camera;
    rendererRef.current = renderer;
    controlsRef.current = controls;

    let scheduledFrame: number | null = null;
    let interactionEndTimer: number | null = null;
    const requestRender = () => {
      if (scheduledFrame !== null) return;
      scheduledFrame = window.requestAnimationFrame(() => {
        scheduledFrame = null;
        controls.update();
        renderer.render(scene, camera);
      });
    };
    requestRenderRef.current = requestRender;

    const onResize = () => {
      if (!previewRef.current || !rendererRef.current || !cameraRef.current) return;
      const { clientWidth, clientHeight } = previewRef.current;
      rendererRef.current.setSize(clientWidth, clientHeight, false);
      cameraRef.current.aspect = clientWidth / clientHeight;
      cameraRef.current.updateProjectionMatrix();
      requestRender();
    };
    const onControlStart = () => {
      if (interactionEndTimer !== null) window.clearTimeout(interactionEndTimer);
      renderer.setPixelRatio(interactionPixelRatio);
      renderer.setSize(container.clientWidth, container.clientHeight, false);
      requestRender();
    };
    const onControlEnd = () => {
      interactionEndTimer = window.setTimeout(() => {
        renderer.setPixelRatio(basePixelRatio);
        renderer.setSize(container.clientWidth, container.clientHeight, false);
        requestRender();
      }, 120);
    };

    controls.addEventListener("start", onControlStart);
    controls.addEventListener("change", requestRender);
    controls.addEventListener("end", onControlEnd);
    window.addEventListener("resize", onResize);
    requestRender();

    return () => {
      if (activeModelRef.current) disposeObject3D(activeModelRef.current);
      disposeMaterialPool(activeMaterialPoolRef.current);
      if (scheduledFrame !== null) window.cancelAnimationFrame(scheduledFrame);
      if (interactionEndTimer !== null) window.clearTimeout(interactionEndTimer);
      requestRenderRef.current = () => {};
      controls.removeEventListener("start", onControlStart);
      controls.removeEventListener("change", requestRender);
      controls.removeEventListener("end", onControlEnd);
      window.removeEventListener("resize", onResize);
      controls.dispose();
      renderer.dispose();
      if (container.contains(renderer.domElement)) container.removeChild(renderer.domElement);
    };
  }, []);

  const resetViewportModel = () => {
    if (activeModelRef.current && sceneRef.current) {
      sceneRef.current.remove(activeModelRef.current);
      disposeObject3D(activeModelRef.current);
      activeModelRef.current = null;
    }
    disposeMaterialPool(activeMaterialPoolRef.current);
    requestRenderRef.current();
  };

  const openModelInWorker = (file: File) => {
    const worker = workerRef.current;
    if (!worker) throw new Error("Worker is not ready");
    const requestId = requestIDRef.current++;
    return new Promise<{ result: ParseResult; defaultStoreyID: number | null }>(
      (resolve, reject) => {
        const onMessage = (event: MessageEvent<WorkerResponse>) => {
          const data = event.data;
          if (data.requestId !== requestId) return;
          if (data.type === "progress") {
            setLoadingDetail(data.message);
            return;
          }
          if (data.type === "open-complete") {
            worker.removeEventListener("message", onMessage);
            resolve({ result: data.result, defaultStoreyID: data.defaultStoreyID });
            return;
          }
          if (data.type === "error") {
            worker.removeEventListener("message", onMessage);
            reject(new Error(data.message));
          }
        };
        worker.addEventListener("message", onMessage);
        worker.postMessage({
          type: "open-model",
          requestId,
          file,
          largeFileMB: LARGE_FILE_MB,
        });
      },
    );
  };

  const buildPreviewFromWorker = (
    storeyIds: number[] | null,
    fullModel: boolean,
  ) => {
    const worker = workerRef.current;
    if (!worker) throw new Error("Worker is not ready");
    const requestId = requestIDRef.current++;
    return new Promise<{
      geometries: Map<number, WorkerGeometryPayload>;
      placements: WorkerPlacementPayload[];
    }>((resolve, reject) => {
      const geometries = new Map<number, WorkerGeometryPayload>();
      const placements: WorkerPlacementPayload[] = [];
      const onMessage = (event: MessageEvent<WorkerResponse>) => {
        const data = event.data;
        if (data.requestId !== requestId) return;
        if (data.type === "progress") {
          setLoadingDetail(data.message);
          return;
        }
        if (data.type === "preview-batch") {
          for (const geometry of data.geometries) {
            geometries.set(geometry.geometryId, geometry);
          }
          placements.push(...data.placements);
          return;
        }
        if (data.type === "preview-complete") {
          worker.removeEventListener("message", onMessage);
          resolve({ geometries, placements });
          return;
        }
        if (data.type === "error") {
          worker.removeEventListener("message", onMessage);
          reject(new Error(data.message));
        }
      };
      worker.addEventListener("message", onMessage);
      worker.postMessage({
        type: "build-preview",
        requestId,
        storeyIds,
        limit: LARGE_FILE_PREVIEW_ELEMENT_LIMIT,
        fullModel,
      });
    });
  };

  const applyPreviewToViewport = (
    geometries: Map<number, WorkerGeometryPayload>,
    placements: WorkerPlacementPayload[],
  ) => {
    if (!sceneRef.current || !cameraRef.current || !controlsRef.current) {
      throw new Error("Preview viewport is not ready");
    }
    const nextPool = new Map<string, THREE.Material>();
    const { object, bounds } = buildModelFromPayload(geometries, placements, nextPool);

    if (activeModelRef.current) {
      sceneRef.current.remove(activeModelRef.current);
      disposeObject3D(activeModelRef.current);
    }
    disposeMaterialPool(activeMaterialPoolRef.current);
    activeMaterialPoolRef.current = nextPool;
    activeModelRef.current = object;
    sceneRef.current.add(object);

    const center = bounds.getCenter(new THREE.Vector3());
    const size = bounds.getSize(new THREE.Vector3()).length() || 10;
    const fitDistance = size * 0.7;
    cameraRef.current.position.set(
      center.x + fitDistance,
      center.y + fitDistance * 0.6,
      center.z + fitDistance,
    );
    controlsRef.current.target.copy(center);
    controlsRef.current.update();
    requestRenderRef.current();
  };

  const handlePickFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setLoading(true);
    setError(null);
    setResult(null);
    setRenderModeText(null);
    setSelectedStoreyValue("all");
    setFullModelMode(false);
    setLoadingDetail("Preparing worker...");
    resetViewportModel();
    workerRef.current?.postMessage({ type: "dispose-model" });

    try {
      const opened = await openModelInWorker(file);
      setResult(opened.result);

      const defaultStoreyIds =
        opened.defaultStoreyID !== null ? [opened.defaultStoreyID] : null;
      if (defaultStoreyIds) setSelectedStoreyValue(String(defaultStoreyIds[0]));

      const previewData = await buildPreviewFromWorker(defaultStoreyIds, false);
      applyPreviewToViewport(previewData.geometries, previewData.placements);
      const scopeText = defaultStoreyIds ? "1 storey" : "all storeys";
      const modeLabel = "Fast";
      setRenderModeText(
        `${modeLabel} mode (${scopeText}): ${previewData.placements.length.toLocaleString()} placements`,
      );
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Failed to load IFC model";
      setError(message);
    } finally {
      setLoading(false);
      setLoadingDetail(null);
    }
  };

  const handleStoreyFilterChange = async (
    event: ChangeEvent<HTMLSelectElement>,
  ) => {
    const value = event.target.value;
    setSelectedStoreyValue(value);
    if (!result) return;

    const selectedStoreyIDs = value === "all" ? null : [Number(value)];
    setLoading(true);
    setError(null);
    setLoadingDetail("Rebuilding preview for selected storey...");
    try {
      const previewData = await buildPreviewFromWorker(
        selectedStoreyIDs,
        fullModelMode,
      );
      applyPreviewToViewport(previewData.geometries, previewData.placements);
      const scopeText = selectedStoreyIDs ? "1 storey" : "all storeys";
      const modeLabel = fullModelMode ? "Full" : "Fast";
      setRenderModeText(
        `${modeLabel} mode (${scopeText}): ${previewData.placements.length.toLocaleString()} placements`,
      );
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Failed to reload selected storey";
      setError(message);
    } finally {
      setLoading(false);
      setLoadingDetail(null);
    }
  };

  const handleModeChange = async (fullModel: boolean) => {
    setFullModelMode(fullModel);
    if (!result) return;

    const selectedStoreyIDs =
      selectedStoreyValue === "all" ? null : [Number(selectedStoreyValue)];
    setLoading(true);
    setError(null);
    setLoadingDetail(
      fullModel
        ? "Rebuilding preview in full model mode..."
        : "Rebuilding preview in fast mode...",
    );
    try {
      const previewData = await buildPreviewFromWorker(selectedStoreyIDs, fullModel);
      applyPreviewToViewport(previewData.geometries, previewData.placements);
      const scopeText = selectedStoreyIDs ? "1 storey" : "all storeys";
      const modeLabel = fullModel ? "Full" : "Fast";
      setRenderModeText(
        `${modeLabel} mode (${scopeText}): ${previewData.placements.length.toLocaleString()} placements`,
      );
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Failed to rebuild preview mode";
      setError(message);
    } finally {
      setLoading(false);
      setLoadingDetail(null);
    }
  };

  return (
    <main className="page page-3d">
      <div ref={previewRef} className="preview preview-fullscreen" />
      <section className="floating-panel floating-panel-compact">
        <label className="picker picker-inline">
          <input
            type="file"
            accept=".ifc,application/octet-stream"
            onChange={handlePickFile}
            disabled={loading}
          />
        </label>

        {result && result.fileSizeMBValue >= LARGE_FILE_MB && result.storeys.length > 0 ? (
          <label className="picker picker-inline">
            <select
              value={selectedStoreyValue}
              onChange={handleStoreyFilterChange}
              disabled={loading}
            >
              <option value="all">All storeys (slower)</option>
              {result.storeys.map((storey) => (
                <option key={storey.id} value={storey.id}>
                  {storey.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <label className="inline-option">
          <input
            type="checkbox"
            checked={fullModelMode}
            onChange={(event) => void handleModeChange(event.target.checked)}
            disabled={loading || !result}
          />
          <span>Full model mode</span>
        </label>

        {loadingDetail ? <p className="inline-note">{loadingDetail}</p> : null}
        {renderModeText ? <p className="inline-note">{renderModeText}</p> : null}
        {error ? <p className="error inline-note">{error}</p> : null}
      </section>
    </main>
  );
}
