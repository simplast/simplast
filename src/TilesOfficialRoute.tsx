import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { DRACOLoader } from "three/examples/jsm/loaders/DRACOLoader.js";
import { KTX2Loader } from "three/examples/jsm/loaders/KTX2Loader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { TilesRenderer } from "3d-tiles-renderer";
import {
  DebugTilesPlugin,
  GLTFExtensionsPlugin,
  ImplicitTilingPlugin,
} from "3d-tiles-renderer/plugins";
import type { Tile } from "3d-tiles-renderer/core";

/** Runtime map; `.d.ts` models `ColorMode` as an empty enum. */
const debugColorModes = DebugTilesPlugin.ColorModes as unknown as Record<string, number>;

const THREE_PKG_VERSION = "0.184.0";
const DRACO_DECODER_BASE = `https://unpkg.com/three@${THREE_PKG_VERSION}/examples/jsm/libs/draco/gltf/`;
const KTX2_BASIS_BASE = `https://unpkg.com/three@${THREE_PKG_VERSION}/examples/jsm/libs/basis/`;

function disposeSceneContent(scene: THREE.Scene) {
  const toRemove: THREE.Object3D[] = [];
  scene.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry?.dispose();
    const material = mesh.material;
    if (Array.isArray(material)) material.forEach((m) => m.dispose());
    else material?.dispose();
    toRemove.push(object);
  });
  for (const object of toRemove) object.parent?.remove(object);
}

type UpAxis = "+Y" | "+Z" | "-Z";

type OfficialRuntimeParams = {
  up: UpAxis;
  errorTarget: number;
  maxDepth: number;
  displayActiveTiles: boolean;
  enableDebug: boolean;
  displayParentBounds: boolean;
  displayBoxBounds: boolean;
  displaySphereBounds: boolean;
  displayRegionBounds: boolean;
  colorMode: number;
  boundsColorMode: number;
  unlit: boolean;
  orthographic: boolean;
  enableUpdate: boolean;
};

function getDebugPlugin(tiles: TilesRenderer): DebugTilesPlugin | null {
  return tiles.getPluginByName("DEBUG_TILES_PLUGIN") as DebugTilesPlugin | null;
}

function hasRegionBounds(root: Tile | null): boolean {
  if (!root?.boundingVolume) return false;
  const bv = root.boundingVolume as { region?: unknown };
  return Boolean(bv.region);
}

/** Couple near/far to orbit distance so tight dolly-in does not hit minDistance-style clipping. */
function updateCameraClipPlanes(camera: THREE.PerspectiveCamera, controls: OrbitControls) {
  const distance = camera.position.distanceTo(controls.target);
  const desiredNear = THREE.MathUtils.clamp(distance * 0.065, 0.0008, 2.5);
  const desiredFar = THREE.MathUtils.clamp(Math.max(400, distance * 180), 400, 100000);
  if (Math.abs(camera.near - desiredNear) > 1e-6 || Math.abs(camera.far - desiredFar) > 0.5) {
    camera.near = desiredNear;
    camera.far = desiredFar;
    camera.updateProjectionMatrix();
  }
}

export default function TilesOfficialRoute() {
  const previewRef = useRef<HTMLDivElement | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const orthoCameraRef = useRef<THREE.OrthographicCamera | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const offsetParentRef = useRef<THREE.Group | null>(null);
  const geospatialRotationParentRef = useRef<THREE.Group | null>(null);
  const tilesRendererRef = useRef<TilesRenderer | null>(null);
  const dracoLoaderRef = useRef<DRACOLoader | null>(null);
  const ktxLoaderRef = useRef<KTX2Loader | null>(null);
  const needsFitRef = useRef(false);

  const boxRef = useRef(new THREE.Box3());
  const sphereRef = useRef(new THREE.Sphere());

  const [jobName, setJobName] = useState("clean_td");
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [up, setUp] = useState<UpAxis>("+Y");
  const [errorTarget, setErrorTarget] = useState(6);
  const [maxDepth, setMaxDepth] = useState(15);
  const [displayActiveTiles, setDisplayActiveTiles] = useState(false);
  const [enableDebug, setEnableDebug] = useState(true);
  const [displayParentBounds, setDisplayParentBounds] = useState(false);
  const [displayBoxBounds, setDisplayBoxBounds] = useState(false);
  const [displaySphereBounds, setDisplaySphereBounds] = useState(false);
  const [displayRegionBounds, setDisplayRegionBounds] = useState(false);
  const [colorMode, setColorMode] = useState(debugColorModes.NONE);
  const [boundsColorMode, setBoundsColorMode] = useState(debugColorModes.NONE);
  const [unlit, setUnlit] = useState(false);
  const [orthographic, setOrthographic] = useState(false);
  const [enableUpdate, setEnableUpdate] = useState(true);

  const runtimeParamsRef = useRef<OfficialRuntimeParams>({
    up,
    errorTarget,
    maxDepth,
    displayActiveTiles,
    enableDebug,
    displayParentBounds,
    displayBoxBounds,
    displaySphereBounds,
    displayRegionBounds,
    colorMode,
    boundsColorMode,
    unlit,
    orthographic,
    enableUpdate,
  });
  runtimeParamsRef.current = {
    up,
    errorTarget,
    maxDepth,
    displayActiveTiles,
    enableDebug,
    displayParentBounds,
    displayBoxBounds,
    displaySphereBounds,
    displayRegionBounds,
    colorMode,
    boundsColorMode,
    unlit,
    orthographic,
    enableUpdate,
  };

  const disposeLoaders = () => {
    dracoLoaderRef.current?.dispose();
    dracoLoaderRef.current = null;
    ktxLoaderRef.current?.dispose();
    ktxLoaderRef.current = null;
  };

  const disposeTilesRenderer = () => {
    const scene = sceneRef.current;
    const tiles = tilesRendererRef.current;
    const geospatial = geospatialRotationParentRef.current;
    const camera = cameraRef.current;
    const ortho = orthoCameraRef.current;
    if (!scene || !tiles) return;
    if (camera) tiles.deleteCamera(camera);
    if (ortho) tiles.deleteCamera(ortho);
    if (geospatial && tiles.group.parent === geospatial) {
      geospatial.remove(tiles.group);
    } else {
      scene.remove(tiles.group);
    }
    tiles.dispose();
    tilesRendererRef.current = null;
    disposeLoaders();
  };

  useEffect(() => {
    const tiles = tilesRendererRef.current;
    if (!tiles) return;
    tiles.parseQueue.autoUpdate = enableUpdate;
    tiles.downloadQueue.autoUpdate = enableUpdate;
    if (enableUpdate) {
      tiles.parseQueue.scheduleJobRun();
      tiles.downloadQueue.scheduleJobRun();
    }
  }, [enableUpdate]);

  useEffect(() => {
    THREE.Cache.enabled = true;
    const container = previewRef.current;
    if (!container) return;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xd8e6f2);

    // Soft sky/ground fill only — main lighting comes from IBL (scene.environment) below.
    const hemiLight = new THREE.HemisphereLight(0xe8f4ff, 0xe2ddd4, 0.28);
    hemiLight.position.set(0, 1, 0);
    // scene.add(hemiLight);

    const camera = new THREE.PerspectiveCamera(
      60,
      container.clientWidth / Math.max(container.clientHeight, 1),
      1,
      10000,
    );
    camera.position.set(400, 400, 400);

    const orthoCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 10000);

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      logarithmicDepthBuffer: true,
    });
    renderer.shadowMap.enabled = false;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(container.clientWidth, container.clientHeight);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.6;
    container.append(renderer.domElement);

    // Image-based lighting: diffuse + spec from all directions (no fixed “sun” angle, no material hacks).
    const pmrem = new THREE.PMREMGenerator(renderer);
    const roomEnv = new RoomEnvironment();
    scene.environment = pmrem.fromScene(roomEnv, 0.04).texture;
    roomEnv.dispose();
    pmrem.dispose();

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.screenSpacePanning = false;
    controls.zoomToCursor = true;
    controls.minDistance = 0;
    controls.maxDistance = 50000;
    controls.target.set(0, 0, 0);

    const offsetParent = new THREE.Group();
    const geospatialRotationParent = new THREE.Group();
    offsetParent.add(geospatialRotationParent);
    scene.add(offsetParent);

    sceneRef.current = scene;
    cameraRef.current = camera;
    orthoCameraRef.current = orthoCamera;
    rendererRef.current = renderer;
    controlsRef.current = controls;
    offsetParentRef.current = offsetParent;
    geospatialRotationParentRef.current = geospatialRotationParent;

    const updateOrthoCamera = () => {
      const cam = cameraRef.current;
      const ortho = orthoCameraRef.current;
      const ctrl = controlsRef.current;
      const ref = previewRef.current;
      if (!cam || !ortho || !ctrl || !ref) return;

      ortho.position.copy(cam.position);
      ortho.rotation.copy(cam.rotation);

      const scale = cam.position.distanceTo(ctrl.target) / 2;
      let aspect = ref.clientWidth / Math.max(ref.clientHeight, 1);
      ortho.left = -aspect * scale;
      ortho.right = aspect * scale;
      ortho.bottom = -scale;
      ortho.top = scale;
      ortho.near = cam.near;
      ortho.far = cam.far;
      ortho.updateProjectionMatrix();
    };

    let frame = 0;
    const tick = () => {
      const p = runtimeParamsRef.current;
      const tiles = tilesRendererRef.current;
      const geospatialRotationParent = geospatialRotationParentRef.current;
      const offsetParent = offsetParentRef.current;
      const renderer = rendererRef.current;
      const camera = cameraRef.current;
      const orthoCamera = orthoCameraRef.current;
      const controls = controlsRef.current;

      controls?.update();
      if (camera && controls && !p.orthographic) {
        updateCameraClipPlanes(camera, controls);
      }

      const geoParent = geospatialRotationParent;
      const offParent = offsetParent;
      if (tiles && renderer && camera && orthoCamera && geoParent && offParent) {
        tiles.errorTarget = p.errorTarget;
        tiles.displayActiveTiles = p.displayActiveTiles;
        tiles.maxDepth = p.maxDepth;

        const plugin = getDebugPlugin(tiles);
        if (plugin) {
          plugin.enabled = p.enableDebug;
          plugin.displayBoxBounds = p.displayBoxBounds;
          plugin.displayParentBounds = p.displayParentBounds;
          plugin.displaySphereBounds = p.displaySphereBounds;
          plugin.displayRegionBounds = p.displayRegionBounds;
          plugin.colorMode = p.colorMode;
          plugin.boundsColorMode = p.boundsColorMode;
          plugin.unlit = p.unlit;
        }

        if (p.orthographic) {
          tiles.deleteCamera(camera);
          tiles.setCamera(orthoCamera);
          tiles.setResolutionFromRenderer(orthoCamera, renderer);
        } else {
          tiles.deleteCamera(orthoCamera);
          tiles.setCamera(camera);
          tiles.setResolutionFromRenderer(camera, renderer);
        }

        const root = tiles.root;
        if (root && hasRegionBounds(root)) {
          tiles.getOrientedBoundingBox(boxRef.current, geoParent.matrix);
          geoParent.matrix.decompose(geoParent.position, geoParent.quaternion, geoParent.scale);
          geoParent.position.set(0, 0, 0);
          geoParent.quaternion.invert();
          geoParent.scale.set(1, 1, 1);
        }

        offParent.rotation.set(0, 0, 0);
        if (p.up === "-Z") {
          offParent.rotation.x = Math.PI / 2;
        } else if (p.up === "+Z") {
          offParent.rotation.x = -Math.PI / 2;
        }
        offParent.updateMatrixWorld(false);

        const box = boxRef.current;
        const sphere = sphereRef.current;
        if (tiles.getBoundingBox(box)) {
          box.getCenter(tiles.group.position);
          tiles.group.position.multiplyScalar(-1);
        } else if (tiles.getBoundingSphere(sphere)) {
          tiles.group.position.copy(sphere.center);
          tiles.group.position.multiplyScalar(-1);
        }

        if (p.enableUpdate) {
          camera.updateMatrixWorld();
          orthoCamera.updateMatrixWorld();
          tiles.update();
        }

        const fitSphere = sphereRef.current;
        if (needsFitRef.current && tiles.getBoundingSphere(fitSphere)) {
          const r = Math.max(1, fitSphere.radius);
          const distance = Math.max(8, r * 2.4);
          camera.position.set(distance, distance * 0.45, distance);
          controls?.target.set(0, 0, 0);
          controls?.update();
          needsFitRef.current = false;
        }
      }

      updateOrthoCamera();
      const activeCamera = p.orthographic ? orthoCamera! : camera!;
      renderer?.render(scene, activeCamera);

      frame = window.requestAnimationFrame(tick);
    };

    const onResize = () => {
      const ref = previewRef.current;
      const rendererValue = rendererRef.current;
      const cameraValue = cameraRef.current;
      if (!ref || !rendererValue || !cameraValue) return;
      const w = ref.clientWidth;
      const h = Math.max(ref.clientHeight, 1);
      rendererValue.setSize(w, h, false);
      cameraValue.aspect = w / h;
      cameraValue.updateProjectionMatrix();
    };

    window.addEventListener("resize", onResize);
    frame = window.requestAnimationFrame(tick);

    return () => {
      window.removeEventListener("resize", onResize);
      window.cancelAnimationFrame(frame);
      disposeTilesRenderer();
      disposeSceneContent(scene);
      scene.environment?.dispose();
      scene.environment = null;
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

  const handleLoad = () => {
    if (
      !sceneRef.current ||
      !cameraRef.current ||
      !rendererRef.current ||
      !geospatialRotationParentRef.current
    ) {
      return;
    }
    if (!tilesetPath) {
      setError("Please provide an output folder name.");
      return;
    }

    setLoading(true);
    setError(null);
    setStatus("Loading tileset (official sample flow)...");
    try {
      disposeTilesRenderer();
      disposeLoaders();

      const dracoLoader = new DRACOLoader();
      dracoLoader.setDecoderPath(DRACO_DECODER_BASE);
      dracoLoaderRef.current = dracoLoader;

      const ktx2loader = new KTX2Loader();
      ktx2loader.setTranscoderPath(KTX2_BASIS_BASE);
      ktx2loader.detectSupport(rendererRef.current);
      ktxLoaderRef.current = ktx2loader;

      const tiles = new TilesRenderer(tilesetPath);
      tiles.registerPlugin(new ImplicitTilingPlugin());
      tiles.registerPlugin(
        new GLTFExtensionsPlugin({
          rtc: true,
          // dracoLoader,
          // ktxLoader: ktx2loader,
          meshoptDecoder: MeshoptDecoder,
        }),
      );
      tiles.fetchOptions = { ...tiles.fetchOptions, mode: "cors" };

      geospatialRotationParentRef.current.add(tiles.group);

      const debugPlugin = new DebugTilesPlugin();
      tiles.registerPlugin(debugPlugin);
      debugPlugin.customColorCallback = (tile: Tile, object: THREE.Object3D) => {
        const depthIsEven = tile.internal.depth % 2 === 0;
        const hex = depthIsEven ? 0xff0000 : 0xffffff;
        object.traverse((c) => {
          const mesh = c as THREE.Mesh;
          if (mesh.isMesh && mesh.material) {
            const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
            for (const m of materials) {
              const mat = m as THREE.Material & { color?: THREE.Color };
              if (mat.color) mat.color.setHex(hex);
            }
          }
        });
      };

      tiles.addEventListener("load-root-tileset", () => {
        needsFitRef.current = true;
      });
      tiles.addEventListener("tiles-load-start", () => {
        setStatus("Streaming visible tiles...");
      });
      tiles.addEventListener("tiles-load-end", () => {
        setStatus("Tiles ready.");
      });
      tiles.addEventListener("load-error", (event: { error?: Error }) => {
        setError(event.error?.message ?? "Tile load failed");
      });

      tilesRendererRef.current = tiles;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load tileset");
    } finally {
      setLoading(false);
    }
  };

  const colorModeOptions = useMemo(
    () => Object.entries(debugColorModes).filter(([, v]) => typeof v === "number") as [string, number][],
    [],
  );

  return (
    <main className="page page-3d">
      <div ref={previewRef} className="preview preview-fullscreen" />
      <section className="floating-panel floating-panel-compact">
        <label className="picker picker-inline">
          <input
            type="text"
            value={jobName}
            onChange={(event) => setJobName(event.target.value)}
            placeholder="td"
            disabled={loading}
          />
        </label>
        <button type="button" className="action" onClick={handleLoad} disabled={loading}>
          {loading ? "Loading..." : "Load Tileset (Official)"}
        </button>

        <label className="inline-option">
          <span className="inline-note">World up</span>
          <select value={up} onChange={(e) => setUp(e.target.value as UpAxis)} disabled={loading}>
            <option value="+Y">+Y</option>
            <option value="+Z">+Z</option>
            <option value="-Z">-Z</option>
          </select>
        </label>
        <label className="picker picker-inline">
          <span className="inline-note">Error target</span>
          <input
            type="number"
            min={0}
            max={50}
            value={errorTarget}
            onChange={(e) => setErrorTarget(Number(e.target.value) || 0)}
            disabled={loading}
          />
        </label>
        <label className="picker picker-inline">
          <span className="inline-note">Max depth</span>
          <input
            type="number"
            min={1}
            max={100}
            value={maxDepth}
            onChange={(e) => setMaxDepth(Number(e.target.value) || 1)}
            disabled={loading}
          />
        </label>
        <label className="inline-option">
          <input
            type="checkbox"
            checked={displayActiveTiles}
            onChange={(e) => setDisplayActiveTiles(e.target.checked)}
            disabled={loading}
          />
          <span>Display active tiles</span>
        </label>
        <label className="inline-option">
          <input
            type="checkbox"
            checked={enableDebug}
            onChange={(e) => setEnableDebug(e.target.checked)}
            disabled={loading}
          />
          <span>Enable debug plugin</span>
        </label>
        <label className="inline-option">
          <input
            type="checkbox"
            checked={displayParentBounds}
            onChange={(e) => setDisplayParentBounds(e.target.checked)}
            disabled={loading}
          />
          <span>Parent bounds</span>
        </label>
        <label className="inline-option">
          <input
            type="checkbox"
            checked={displayBoxBounds}
            onChange={(e) => setDisplayBoxBounds(e.target.checked)}
            disabled={loading}
          />
          <span>Box bounds</span>
        </label>
        <label className="inline-option">
          <input
            type="checkbox"
            checked={displaySphereBounds}
            onChange={(e) => setDisplaySphereBounds(e.target.checked)}
            disabled={loading}
          />
          <span>Sphere bounds</span>
        </label>
        <label className="inline-option">
          <input
            type="checkbox"
            checked={displayRegionBounds}
            onChange={(e) => setDisplayRegionBounds(e.target.checked)}
            disabled={loading}
          />
          <span>Region bounds</span>
        </label>
        <label className="inline-option">
          <input
            type="checkbox"
            checked={unlit}
            onChange={(e) => setUnlit(e.target.checked)}
            disabled={loading}
          />
          <span>Unlit (debug)</span>
        </label>
        <label className="inline-option">
          <input
            type="checkbox"
            checked={orthographic}
            onChange={(e) => setOrthographic(e.target.checked)}
            disabled={loading}
          />
          <span>Orthographic camera</span>
        </label>
        <label className="inline-option">
          <input
            type="checkbox"
            checked={enableUpdate}
            onChange={(e) => setEnableUpdate(e.target.checked)}
            disabled={loading}
          />
          <span>Enable tile update queues</span>
        </label>

        <label className="inline-option">
          <span className="inline-note">Tile color mode</span>
          <select
            value={colorMode}
            onChange={(e) => setColorMode(Number(e.target.value))}
            disabled={loading}
          >
            {colorModeOptions.map(([name, val]) => (
              <option key={name} value={val}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label className="inline-option">
          <span className="inline-note">Bounds color mode</span>
          <select
            value={boundsColorMode}
            onChange={(e) => setBoundsColorMode(Number(e.target.value))}
            disabled={loading}
          >
            {colorModeOptions.map(([name, val]) => (
              <option key={name} value={val}>
                {name}
              </option>
            ))}
          </select>
        </label>

        {status ? <p className="inline-note">{status}</p> : null}
        {error ? <p className="error inline-note">{error}</p> : null}
      </section>
    </main>
  );
}
