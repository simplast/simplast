import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
} from "react";
import {
  IFCBEAM,
  IFCBUILDINGELEMENTPROXY,
  IFCBUILDINGSTOREY,
  IFCCOLUMN,
  IFCRELCONTAINEDINSPATIALSTRUCTURE,
  IFCCURTAINWALL,
  IFCDOOR,
  IFCMEMBER,
  IFCPLATE,
  IFCPROJECT,
  IFCROOF,
  IFCSLAB,
  IFCSTAIR,
  IFCWALL,
  IFCWALLSTANDARDCASE,
  IFCWINDOW,
  IfcAPI,
  type IfcLineObject,
} from "web-ifc";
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

type BuildResult = {
  object: THREE.Object3D;
  bounds: THREE.Box3;
};

type InstanceBucket = {
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
  matrices: THREE.Matrix4[];
};

const ifcApi = new IfcAPI();
let initialized = false;
const wasmPath = "/wasm/";
const GEOMETRY_BATCH_SIZE = 40;
const MAX_PIXEL_RATIO = 1.25;
const INTERACTION_PIXEL_RATIO = 0.75;
const LARGE_FILE_MB = 300;
const LARGE_FILE_PREVIEW_ELEMENT_LIMIT = 20000;
const PREVIEW_GEOMETRY_TYPES = [
  IFCWALL,
  IFCWALLSTANDARDCASE,
  IFCSLAB,
  IFCCOLUMN,
  IFCBEAM,
  IFCROOF,
  IFCSTAIR,
  IFCDOOR,
  IFCWINDOW,
  IFCCURTAINWALL,
  IFCMEMBER,
  IFCPLATE,
  IFCBUILDINGELEMENTPROXY,
];
const DEFAULT_LARGE_FILE_STOREY_COUNT = 1;

async function ensureIfcApiReady() {
  if (initialized) return;
  ifcApi.SetWasmPath(wasmPath);
  await ifcApi.Init();
  initialized = true;
}

function getNameFromLine(line: IfcLineObject | null): string | undefined {
  if (!line || typeof line !== "object") return undefined;
  const raw = (line as unknown as Record<string, unknown>).Name;
  if (!raw || typeof raw !== "object") return undefined;
  const value = (raw as Record<string, unknown>).value;
  return typeof value === "string" ? value : undefined;
}

function disposeObject3D(root: THREE.Object3D) {
  const disposedGeometries = new Set<THREE.BufferGeometry>();
  root.traverse((child) => {
    const maybeMesh = child as THREE.Mesh | THREE.InstancedMesh;
    if (maybeMesh.isMesh) {
      const geometry = maybeMesh.geometry;
      if (geometry && !disposedGeometries.has(geometry)) {
        geometry.dispose();
        disposedGeometries.add(geometry);
      }
    }
  });
}

function disposeMaterialPool(pool: Map<string, THREE.Material>) {
  for (const material of pool.values()) {
    material.dispose();
  }
  pool.clear();
}

function safeDelete(value: unknown) {
  if (!value || typeof value !== "object") return;
  const deleter = (value as { delete?: () => void }).delete;
  if (typeof deleter === "function") {
    deleter.call(value);
  }
}

function createMaterialKey(color: { x: number; y: number; z: number; w: number }) {
  return [
    color.x.toFixed(3),
    color.y.toFixed(3),
    color.z.toFixed(3),
    color.w.toFixed(3),
  ].join("|");
}

function getOrCreateMaterial(
  materialPool: Map<string, THREE.Material>,
  color: { x: number; y: number; z: number; w: number },
) {
  const key = createMaterialKey(color);
  const existing = materialPool.get(key);
  if (existing) return existing;

  const material = new THREE.MeshLambertMaterial({
    color: new THREE.Color(color.x, color.y, color.z),
    opacity: Math.max(0.05, Math.min(1, color.w)),
    transparent: color.w < 1,
    side: THREE.FrontSide,
  });
  materialPool.set(key, material);
  return material;
}

function createBufferGeometryFromIfc(
  modelID: number,
  geometryExpressID: number,
): THREE.BufferGeometry {
  const geometry = ifcApi.GetGeometry(modelID, geometryExpressID);
  try {
    const vertices = ifcApi.GetVertexArray(
      geometry.GetVertexData(),
      geometry.GetVertexDataSize(),
    );
    const indices = ifcApi.GetIndexArray(
      geometry.GetIndexData(),
      geometry.GetIndexDataSize(),
    );

    const hasNormals = vertices.length % 6 === 0;
    const stride = hasNormals ? 6 : 3;
    const vertexCount = vertices.length / stride;
    const positions = new Float32Array(vertexCount * 3);
    const normals = hasNormals ? new Float32Array(vertexCount * 3) : null;

    for (let k = 0; k < vertexCount; k += 1) {
      const src = k * stride;
      const dst = k * 3;
      positions[dst] = vertices[src];
      positions[dst + 1] = vertices[src + 1];
      positions[dst + 2] = vertices[src + 2];
      if (normals) {
        normals[dst] = vertices[src + 3];
        normals[dst + 1] = vertices[src + 4];
        normals[dst + 2] = vertices[src + 5];
      }
    }

    const buffer = new THREE.BufferGeometry();
    buffer.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    buffer.setIndex(new THREE.BufferAttribute(indices, 1));
    if (normals) {
      buffer.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
    } else {
      buffer.computeVertexNormals();
    }
    buffer.computeBoundingBox();
    return buffer;
  } finally {
    safeDelete(geometry);
  }
}

function readRefValue(value: unknown): number | null {
  if (!value || typeof value !== "object") return null;
  const refValue = (value as Record<string, unknown>).value;
  return typeof refValue === "number" ? refValue : null;
}

function getStoreyElementMap(modelID: number): Map<number, Set<number>> {
  const map = new Map<number, Set<number>>();
  const relationIDs = ifcApi.GetLineIDsWithType(
    modelID,
    IFCRELCONTAINEDINSPATIALSTRUCTURE,
  );

  for (let i = 0; i < relationIDs.size(); i += 1) {
    const line = ifcApi.GetLine(modelID, relationIDs.get(i), false);
    if (!line || typeof line !== "object") continue;

    const related = (line as Record<string, unknown>).RelatedElements;
    const relatingStructure = (line as Record<string, unknown>).RelatingStructure;
    const storeyID = readRefValue(relatingStructure);
    if (!storeyID || !Array.isArray(related)) continue;

    let bucket = map.get(storeyID);
    if (!bucket) {
      bucket = new Set<number>();
      map.set(storeyID, bucket);
    }

    for (const item of related) {
      const elementID = readRefValue(item);
      if (elementID) bucket.add(elementID);
    }
  }

  return map;
}

function collectPreviewExpressIDs(
  modelID: number,
  limit: number,
  allowedElementIDs?: Set<number>,
): number[] {
  const selected: number[] = [];
  const seen = new Set<number>();
  for (const type of PREVIEW_GEOMETRY_TYPES) {
    if (selected.length >= limit) break;
    const ids = ifcApi.GetLineIDsWithType(modelID, type);
    for (let i = 0; i < ids.size() && selected.length < limit; i += 1) {
      const id = ids.get(i);
      if (allowedElementIDs && !allowedElementIDs.has(id)) continue;
      if (seen.has(id)) continue;
      seen.add(id);
      selected.push(id);
    }
  }
  return selected;
}

function buildModelObject(
  modelID: number,
  materialPool: Map<string, THREE.Material>,
  expressIDs: number[] | null,
  onProgress?: (done: number, total: number) => void,
): Promise<BuildResult> {
  const group = new THREE.Group();
  const allMeshes = expressIDs ? null : ifcApi.LoadAllGeometry(modelID);
  const total = expressIDs ? expressIDs.length : allMeshes?.size() ?? 0;
  const bounds = new THREE.Box3();
  const transformedBounds = new THREE.Box3();
  const transform = new THREE.Matrix4();
  const geometryCache = new Map<number, THREE.BufferGeometry>();
  const instanceBuckets = new Map<string, InstanceBucket>();
  let hasBounds = false;

  return new Promise((resolve) => {
    let meshIndex = 0;

    const processBatch = () => {
      const batchEnd = Math.min(total, meshIndex + GEOMETRY_BATCH_SIZE);

      for (; meshIndex < batchEnd; meshIndex += 1) {
        let flatMesh: ReturnType<typeof ifcApi.GetFlatMesh> | null = null;
        if (expressIDs) {
          try {
            flatMesh = ifcApi.GetFlatMesh(modelID, expressIDs[meshIndex]);
          } catch {
            flatMesh = null;
          }
        } else if (allMeshes) {
          flatMesh = allMeshes.get(meshIndex);
        }
        if (!flatMesh) continue;

        for (let j = 0; j < flatMesh.geometries.size(); j += 1) {
          const placedGeometry = flatMesh.geometries.get(j);
          try {
            let baseGeometry = geometryCache.get(placedGeometry.geometryExpressID);
            if (!baseGeometry) {
              baseGeometry = createBufferGeometryFromIfc(
                modelID,
                placedGeometry.geometryExpressID,
              );
              geometryCache.set(placedGeometry.geometryExpressID, baseGeometry);
            }

            if (baseGeometry.boundingBox) {
              transform.fromArray(placedGeometry.flatTransformation);
              transformedBounds
                .copy(baseGeometry.boundingBox)
                .applyMatrix4(transform);
              bounds.union(transformedBounds);
              hasBounds = true;
            }

            const material = getOrCreateMaterial(materialPool, placedGeometry.color);
            const bucketKey = `${placedGeometry.geometryExpressID}|${createMaterialKey(placedGeometry.color)}`;
            let bucket = instanceBuckets.get(bucketKey);
            if (!bucket) {
              bucket = {
                geometry: baseGeometry,
                material,
                matrices: [],
              };
              instanceBuckets.set(bucketKey, bucket);
            }
            bucket.matrices.push(new THREE.Matrix4().fromArray(placedGeometry.flatTransformation));
          } catch {
            // Skip invalid geometry and continue rendering the rest.
          }
        }
        safeDelete(flatMesh);
      }

      onProgress?.(meshIndex, total);
      if (meshIndex < total) {
        window.requestAnimationFrame(processBatch);
      } else {
        for (const bucket of instanceBuckets.values()) {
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

        resolve({
          object: group,
          bounds: hasBounds
            ? bounds
            : new THREE.Box3(
                new THREE.Vector3(-5, -5, -5),
                new THREE.Vector3(5, 5, 5),
              ),
        });
      }
    };

    processBatch();
  });
}

async function parseModelStats(file: File): Promise<{
  modelID: number;
  result: ParseResult;
}> {
  await ensureIfcApiReady();
  const fileSizeMBValue = file.size / 1024 / 1024;
  const bytes = new Uint8Array(await file.arrayBuffer());
  const modelID = ifcApi.OpenModel(bytes);

  const projectIDs = ifcApi.GetLineIDsWithType(modelID, IFCPROJECT);
  const storeyIDs = ifcApi.GetLineIDsWithType(modelID, IFCBUILDINGSTOREY);

  let projectName: string | undefined;
  if (projectIDs.size() > 0) {
    const id = projectIDs.get(0);
    const line = ifcApi.GetLine(modelID, id, false);
    projectName = getNameFromLine(line);
  }

  const storeys: Array<{ id: number; name: string }> = [];
  const storeyNames: string[] = [];
  for (let i = 0; i < storeyIDs.size(); i += 1) {
    const id = storeyIDs.get(i);
    const line = ifcApi.GetLine(modelID, id, false);
    const name = getNameFromLine(line);
    if (name) {
      storeyNames.push(name);
      storeys.push({ id, name });
    }
  }

  const maxExpressID = ifcApi.GetMaxExpressID(modelID);
  const totalEntitiesText =
    fileSizeMBValue >= LARGE_FILE_MB
      ? `~${maxExpressID} (estimated)`
      : ifcApi.GetAllLines(modelID).size().toString();

  return {
    modelID,
    result: {
      fileName: file.name,
      fileSizeMB: fileSizeMBValue.toFixed(2),
      fileSizeMBValue,
      totalEntitiesText,
      projectName,
      storeys,
      storeyNames,
    },
  };
}

export default function App() {
  const [loading, setLoading] = useState(false);
  const [loadingDetail, setLoadingDetail] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ParseResult | null>(null);
  const [renderModeText, setRenderModeText] = useState<string | null>(null);
  const [selectedStoreyValue, setSelectedStoreyValue] = useState<string>("all");
  const previewRef = useRef<HTMLDivElement | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const activeModelRef = useRef<THREE.Object3D | null>(null);
  const activeModelIDRef = useRef<number | null>(null);
  const activeMaterialPoolRef = useRef<Map<string, THREE.Material>>(new Map());
  const storeyElementMapRef = useRef<Map<number, Set<number>> | null>(null);
  const requestRenderRef = useRef<() => void>(() => {});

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
      if (interactionEndTimer !== null) {
        window.clearTimeout(interactionEndTimer);
        interactionEndTimer = null;
      }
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
      if (activeModelRef.current) {
        disposeObject3D(activeModelRef.current);
      }
      disposeMaterialPool(activeMaterialPoolRef.current);
      if (activeModelIDRef.current !== null) {
        ifcApi.CloseModel(activeModelIDRef.current);
      }
      if (scheduledFrame !== null) {
        window.cancelAnimationFrame(scheduledFrame);
      }
      if (interactionEndTimer !== null) {
        window.clearTimeout(interactionEndTimer);
      }
      requestRenderRef.current = () => {};
      controls.removeEventListener("start", onControlStart);
      controls.removeEventListener("change", requestRender);
      controls.removeEventListener("end", onControlEnd);
      window.removeEventListener("resize", onResize);
      controls.dispose();
      renderer.dispose();
      if (container.contains(renderer.domElement)) {
        container.removeChild(renderer.domElement);
      }
    };
  }, []);

  const loadIfcToViewport = async (
    modelID: number,
    fileSizeMB: number,
    selectedStoreyIDs: number[] | null,
  ) => {
    if (
      !sceneRef.current ||
      !cameraRef.current ||
      !controlsRef.current
    ) {
      throw new Error("Preview viewport is not ready");
    }

    const nextMaterialPool = new Map<string, THREE.Material>();
    let lastProgressUpdate = 0;
    let expressIDs: number[] | null = null;
    if (fileSizeMB >= LARGE_FILE_MB) {
      setLoadingDetail("Selecting key elements for fast preview...");
      if (!storeyElementMapRef.current) {
        setLoadingDetail("Mapping elements by storey...");
        storeyElementMapRef.current = getStoreyElementMap(modelID);
      }
      let allowedElementIDs: Set<number> | undefined;
      if (selectedStoreyIDs && selectedStoreyIDs.length > 0) {
        allowedElementIDs = new Set<number>();
        for (const storeyID of selectedStoreyIDs) {
          const ids = storeyElementMapRef.current.get(storeyID);
          if (!ids) continue;
          for (const id of ids) allowedElementIDs.add(id);
        }
      }
      expressIDs = collectPreviewExpressIDs(
        modelID,
        LARGE_FILE_PREVIEW_ELEMENT_LIMIT,
        allowedElementIDs,
      );
      const scopeText =
        selectedStoreyIDs && selectedStoreyIDs.length > 0
          ? `${selectedStoreyIDs.length} storey`
          : "all storeys";
      setRenderModeText(
        `Fast preview mode (${scopeText}): rendering ${expressIDs.length.toLocaleString()} key elements`,
      );
    } else {
      setRenderModeText(null);
    }
    const { object: modelObject, bounds } = await buildModelObject(
      modelID,
      nextMaterialPool,
      expressIDs,
      (done, total) => {
        const now = performance.now();
        if (done !== total && now - lastProgressUpdate < 120) return;
        lastProgressUpdate = now;
        setLoadingDetail(`Building geometry ${done}/${total}`);
      },
    );

    if (activeModelRef.current) {
      sceneRef.current.remove(activeModelRef.current);
      disposeObject3D(activeModelRef.current);
    }
    disposeMaterialPool(activeMaterialPoolRef.current);

    activeMaterialPoolRef.current = nextMaterialPool;
    activeModelRef.current = modelObject;
    sceneRef.current.add(modelObject);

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

  const resetPreviousModel = () => {
    if (activeModelIDRef.current !== null) {
      ifcApi.CloseModel(activeModelIDRef.current);
      activeModelIDRef.current = null;
    }
    if (activeModelRef.current && sceneRef.current) {
      sceneRef.current.remove(activeModelRef.current);
      disposeObject3D(activeModelRef.current);
      activeModelRef.current = null;
    }
    disposeMaterialPool(activeMaterialPoolRef.current);
    storeyElementMapRef.current = null;
  };

  const title = useMemo(() => {
    if (loading) return "Parsing IFC...";
    if (result) return "IFC parsed successfully";
    return "Upload IFC file";
  }, [loading, result]);

  const handlePickFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    let openedModelID: number | null = null;

    setLoading(true);
    setError(null);
    setResult(null);
    setRenderModeText(null);
    setSelectedStoreyValue("all");
    setLoadingDetail("Reading IFC bytes...");

    try {
      resetPreviousModel();
      setLoadingDetail("Parsing IFC structure...");
      const { modelID, result: nextResult } = await parseModelStats(file);
      openedModelID = modelID;
      const isLargeFile = nextResult.fileSizeMBValue >= LARGE_FILE_MB;
      const defaultStoreys = isLargeFile
        ? nextResult.storeys
            .slice(0, DEFAULT_LARGE_FILE_STOREY_COUNT)
            .map((item) => item.id)
        : null;
      if (defaultStoreys && defaultStoreys.length > 0) {
        setSelectedStoreyValue(String(defaultStoreys[0]));
      }
      setLoadingDetail("Building preview geometry...");
      await loadIfcToViewport(modelID, nextResult.fileSizeMBValue, defaultStoreys);
      activeModelIDRef.current = modelID;
      setResult(nextResult);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Failed to parse IFC file";
      setError(message);
      if (openedModelID !== null) {
        ifcApi.CloseModel(openedModelID);
      }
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
    if (!result || activeModelIDRef.current === null) return;

    const selectedStoreyIDs = value === "all" ? null : [Number(value)];
    setLoading(true);
    setError(null);
    setLoadingDetail("Reloading selected storey...");
    try {
      await loadIfcToViewport(
        activeModelIDRef.current,
        result.fileSizeMBValue,
        selectedStoreyIDs,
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

  return (
    <main className="page">
      <section className="card">
        <h1>IFC Preview MVP</h1>
        <p className="subtitle">{loadingDetail ?? title}</p>

        <label className="picker">
          <span>Select an IFC file</span>
          <input
            type="file"
            accept=".ifc,application/octet-stream"
            onChange={handlePickFile}
            disabled={loading}
          />
        </label>

        {result && result.fileSizeMBValue >= LARGE_FILE_MB && result.storeys.length > 0 ? (
          <label className="picker">
            <span>Preview storey (large file)</span>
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

        <div ref={previewRef} className="preview" />

        {error ? <p className="error">{error}</p> : null}

        {result ? (
          <div className="result">
            <p>
              <strong>File:</strong> {result.fileName} ({result.fileSizeMB} MB)
            </p>
            <p>
              <strong>Total entities:</strong> {result.totalEntitiesText}
            </p>
            <p>
              <strong>Project:</strong> {result.projectName ?? "Unknown"}
            </p>
            <p>
              <strong>Building storeys:</strong> {result.storeyNames.length}
            </p>
            {result.storeyNames.length > 0 ? (
              <ul>
                {result.storeyNames.map((name, index) => (
                  <li key={`${name}-${index}`}>{name}</li>
                ))}
              </ul>
            ) : null}
            {renderModeText ? (
              <p>
                <strong>Render mode:</strong> {renderModeText}
              </p>
            ) : null}
          </div>
        ) : null}
      </section>
    </main>
  );
}
