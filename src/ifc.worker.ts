/// <reference lib="webworker" />

import {
  IFCBEAM,
  IFCBUILDINGELEMENTPROXY,
  IFCBUILDINGSTOREY,
  IFCCOLUMN,
  IFCCURTAINWALL,
  IFCDOOR,
  IFCMEMBER,
  IFCPLATE,
  IFCPROJECT,
  IFCRELCONTAINEDINSPATIALSTRUCTURE,
  IFCROOF,
  IFCSLAB,
  IFCSPACE,
  IFCSTAIR,
  IFCWALL,
  IFCWALLSTANDARDCASE,
  IFCWINDOW,
  IFCOPENINGELEMENT,
  IfcAPI,
  type IfcLineObject,
  IFCRAILING,
} from "web-ifc";

type Storey = { id: number; name: string };

type ParseResult = {
  fileName: string;
  fileSizeMB: string;
  fileSizeMBValue: number;
  totalEntitiesText: string;
  projectName?: string;
  storeys: Storey[];
  storeyNames: string[];
};

type GeometryPayload = {
  geometryId: number;
  positions: Float32Array;
  normals: Float32Array | null;
  indices: Uint32Array;
  bboxMin: [number, number, number];
  bboxMax: [number, number, number];
};

type PlacementPayload = {
  geometryId: number;
  color: [number, number, number, number];
  matrix: number[];
};

type OpenModelMessage = {
  type: "open-model";
  requestId: number;
  file: File;
  largeFileMB: number;
};

type BuildPreviewMessage = {
  type: "build-preview";
  requestId: number;
  storeyIds: number[] | null;
  limit: number;
  fullModel: boolean;
};

type DisposeMessage = {
  type: "dispose-model";
};

type WorkerMessage = OpenModelMessage | BuildPreviewMessage | DisposeMessage;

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
  IFCRAILING
];

const api = new IfcAPI();
const wasmPath = "/wasm/";
let initialized = false;
let modelID: number | null = null;
let currentFile: File | null = null;
let storeyElementMap = new Map<number, Set<number>>();
const geometryCache = new Map<number, GeometryPayload>();

const EXCLUDED_FULL_MODE_TYPES = new Set<number>([
  IFCSPACE,
  IFCOPENINGELEMENT,
]);

function postMessageWithRequest(requestId: number, payload: Record<string, unknown>) {
  self.postMessage({ requestId, ...payload });
}

async function ensureReady() {
  if (initialized) return;
  api.SetWasmPath(wasmPath);
  await api.Init();
  initialized = true;
}

function safeDelete(value: unknown) {
  if (!value || typeof value !== "object") return;
  const deleter = (value as { delete?: () => void }).delete;
  if (typeof deleter === "function") deleter.call(value);
}

function getNameFromLine(line: IfcLineObject | null): string | undefined {
  if (!line || typeof line !== "object") return undefined;
  const raw = (line as unknown as Record<string, unknown>).Name;
  if (!raw || typeof raw !== "object") return undefined;
  const value = (raw as Record<string, unknown>).value;
  return typeof value === "string" ? value : undefined;
}

function readRefValue(value: unknown): number | null {
  if (!value || typeof value !== "object") return null;
  const refValue = (value as Record<string, unknown>).value;
  return typeof refValue === "number" ? refValue : null;
}

function buildStoreyElementMap(inputModelID: number): Map<number, Set<number>> {
  const map = new Map<number, Set<number>>();
  const relationIDs = api.GetLineIDsWithType(
    inputModelID,
    IFCRELCONTAINEDINSPATIALSTRUCTURE,
  );
  for (let i = 0; i < relationIDs.size(); i += 1) {
    const line = api.GetLine(inputModelID, relationIDs.get(i), false);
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
  inputModelID: number,
  limit: number,
  fullModel: boolean,
  allowedElementIDs?: Set<number>,
) {
  if (fullModel) {
    const candidateIDs =
      allowedElementIDs && allowedElementIDs.size > 0
        ? Array.from(allowedElementIDs)
        : (() => {
            // Prefer spatially contained elements to avoid non-building context objects.
            const contained = new Set<number>();
            for (const ids of storeyElementMap.values()) {
              for (const id of ids) contained.add(id);
            }
            if (contained.size > 0) return Array.from(contained);

            // Fallback when spatial relationships are missing in IFC.
            const maxExpressID = api.GetMaxExpressID(inputModelID);
            const all: number[] = [];
            for (let id = 1; id <= maxExpressID; id += 1) all.push(id);
            return all;
          })();

    const filtered = candidateIDs.filter((id) => {
      try {
        const type = api.GetLineType(inputModelID, id);
        return !EXCLUDED_FULL_MODE_TYPES.has(type);
      } catch {
        return false;
      }
    });
    if (filtered.length > 0) {
      return filtered;
    }
    return candidateIDs;
  }

  const selected: number[] = [];
  const seen = new Set<number>();
  for (const type of PREVIEW_GEOMETRY_TYPES) {
    if (selected.length >= limit) break;
    const ids = api.GetLineIDsWithType(inputModelID, type);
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

function getOrCreateGeometryPayload(
  inputModelID: number,
  geometryExpressID: number,
): GeometryPayload {
  const cached = geometryCache.get(geometryExpressID);
  if (cached) return cached;

  const geometry = api.GetGeometry(inputModelID, geometryExpressID);
  try {
    const vertices = api.GetVertexArray(
      geometry.GetVertexData(),
      geometry.GetVertexDataSize(),
    );
    const indices = api.GetIndexArray(
      geometry.GetIndexData(),
      geometry.GetIndexDataSize(),
    );

    const hasNormals = vertices.length % 6 === 0;
    const stride = hasNormals ? 6 : 3;
    const vertexCount = vertices.length / stride;
    const positions = new Float32Array(vertexCount * 3);
    const normals = hasNormals ? new Float32Array(vertexCount * 3) : null;

    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let minZ = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    let maxZ = Number.NEGATIVE_INFINITY;

    for (let k = 0; k < vertexCount; k += 1) {
      const src = k * stride;
      const dst = k * 3;
      const x = vertices[src];
      const y = vertices[src + 1];
      const z = vertices[src + 2];
      positions[dst] = x;
      positions[dst + 1] = y;
      positions[dst + 2] = z;

      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      minZ = Math.min(minZ, z);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
      maxZ = Math.max(maxZ, z);

      if (normals) {
        normals[dst] = vertices[src + 3];
        normals[dst + 1] = vertices[src + 4];
        normals[dst + 2] = vertices[src + 5];
      }
    }

    const payload: GeometryPayload = {
      geometryId: geometryExpressID,
      positions,
      normals,
      indices: new Uint32Array(indices),
      bboxMin: [minX, minY, minZ],
      bboxMax: [maxX, maxY, maxZ],
    };
    geometryCache.set(geometryExpressID, payload);
    return payload;
  } finally {
    safeDelete(geometry);
  }
}

async function handleOpenModel(message: OpenModelMessage) {
  const { requestId, file, largeFileMB } = message;
  await ensureReady();

  if (modelID !== null) {
    api.CloseModel(modelID);
    modelID = null;
  }
  geometryCache.clear();
  storeyElementMap = new Map();
  currentFile = file;

  postMessageWithRequest(requestId, {
    type: "progress",
    message: "Opening IFC model by file chunks...",
  });

  const reader = new FileReaderSync();
  const nextModelID = api.OpenModelFromCallback((offset, size) => {
    if (!currentFile) return new Uint8Array();
    const chunk = currentFile.slice(offset, offset + size);
    const buffer = reader.readAsArrayBuffer(chunk);
    return new Uint8Array(buffer);
  });

  modelID = nextModelID;
  const projectIDs = api.GetLineIDsWithType(nextModelID, IFCPROJECT);
  const storeyIDs = api.GetLineIDsWithType(nextModelID, IFCBUILDINGSTOREY);

  let projectName: string | undefined;
  if (projectIDs.size() > 0) {
    const projectLine = api.GetLine(nextModelID, projectIDs.get(0), false);
    projectName = getNameFromLine(projectLine);
  }

  const storeys: Storey[] = [];
  const storeyNames: string[] = [];
  for (let i = 0; i < storeyIDs.size(); i += 1) {
    const id = storeyIDs.get(i);
    const line = api.GetLine(nextModelID, id, false);
    const name = getNameFromLine(line);
    if (name) {
      storeys.push({ id, name });
      storeyNames.push(name);
    }
  }

  postMessageWithRequest(requestId, {
    type: "progress",
    message: "Mapping model elements by storey...",
  });
  storeyElementMap = buildStoreyElementMap(nextModelID);

  const fileSizeMBValue = file.size / 1024 / 1024;
  const totalEntitiesText =
    fileSizeMBValue >= largeFileMB
      ? `~${api.GetMaxExpressID(nextModelID)} (estimated)`
      : api.GetAllLines(nextModelID).size().toString();

  const result: ParseResult = {
    fileName: file.name,
    fileSizeMB: fileSizeMBValue.toFixed(2),
    fileSizeMBValue,
    totalEntitiesText,
    projectName,
    storeys,
    storeyNames,
  };

  const defaultStoreyID =
    fileSizeMBValue >= largeFileMB && storeys.length > 0 ? storeys[0].id : null;

  postMessageWithRequest(requestId, {
    type: "open-complete",
    result,
    defaultStoreyID,
  });
}

async function handleBuildPreview(message: BuildPreviewMessage) {
  const { requestId, storeyIds, limit, fullModel } = message;
  if (modelID === null) {
    postMessageWithRequest(requestId, {
      type: "error",
      message: "No IFC model is currently loaded in worker",
    });
    return;
  }

  let allowedElementIDs: Set<number> | undefined;
  if (storeyIds && storeyIds.length > 0) {
    allowedElementIDs = new Set<number>();
    for (const storeyID of storeyIds) {
      const ids = storeyElementMap.get(storeyID);
      if (!ids) continue;
      for (const id of ids) allowedElementIDs.add(id);
    }
  }

  const expressIDs = collectPreviewExpressIDs(
    modelID,
    limit,
    fullModel,
    allowedElementIDs,
  );
  postMessageWithRequest(requestId, {
    type: "progress",
    done: 0,
    total: expressIDs.length,
    message: `Extracting preview meshes 0/${expressIDs.length}`,
  });

  const emittedGeometries = new Set<number>();
  let batchGeometries: GeometryPayload[] = [];
  let batchPlacements: PlacementPayload[] = [];

  const flushBatch = () => {
    if (batchGeometries.length === 0 && batchPlacements.length === 0) return;
    postMessageWithRequest(requestId, {
      type: "preview-batch",
      geometries: batchGeometries,
      placements: batchPlacements,
    });
    batchGeometries = [];
    batchPlacements = [];
  };

  for (let i = 0; i < expressIDs.length; i += 1) {
    let flatMesh: ReturnType<typeof api.GetFlatMesh> | null = null;
    try {
      flatMesh = api.GetFlatMesh(modelID, expressIDs[i]);
    } catch {
      flatMesh = null;
    }
    if (!flatMesh) continue;

    for (let j = 0; j < flatMesh.geometries.size(); j += 1) {
      const placedGeometry = flatMesh.geometries.get(j);
      try {
        const geometryID = placedGeometry.geometryExpressID;
        if (!emittedGeometries.has(geometryID)) {
          batchGeometries.push(getOrCreateGeometryPayload(modelID, geometryID));
          emittedGeometries.add(geometryID);
        }
        batchPlacements.push({
          geometryId: geometryID,
          color: [
            placedGeometry.color.x,
            placedGeometry.color.y,
            placedGeometry.color.z,
            placedGeometry.color.w,
          ],
          matrix: [...placedGeometry.flatTransformation],
        });
        if (batchPlacements.length >= 900) flushBatch();
      } catch {
        // Skip invalid geometry placement.
      }
    }
    safeDelete(flatMesh);

    if (i % 60 === 0 || i === expressIDs.length - 1) {
      postMessageWithRequest(requestId, {
        type: "progress",
        done: i + 1,
        total: expressIDs.length,
        message: `Extracting preview meshes ${i + 1}/${expressIDs.length}`,
      });
    }
  }

  flushBatch();
  postMessageWithRequest(requestId, {
    type: "preview-complete",
  });
}

self.onmessage = async (event: MessageEvent<WorkerMessage>) => {
  try {
    const message = event.data;
    if (message.type === "open-model") {
      await handleOpenModel(message);
      return;
    }
    if (message.type === "build-preview") {
      await handleBuildPreview(message);
      return;
    }
    if (message.type === "dispose-model") {
      if (modelID !== null) api.CloseModel(modelID);
      modelID = null;
      currentFile = null;
      storeyElementMap = new Map();
      geometryCache.clear();
    }
  } catch (error) {
    const requestId =
      "requestId" in event.data && typeof event.data.requestId === "number"
        ? event.data.requestId
        : -1;
    const message =
      error instanceof Error ? error.message : "Worker failed unexpectedly";
    postMessageWithRequest(requestId, { type: "error", message });
  }
};
