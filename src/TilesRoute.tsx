import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

type TilesetNode = {
  content?: { uri?: string; url?: string };
  contents?: Array<{ uri?: string; url?: string }>;
  children?: TilesetNode[];
};

type TilesetDocument = {
  root?: TilesetNode;
};

function collectUris(node: TilesetNode | undefined, uris: Set<string>) {
  if (!node) return;
  const uri = node.content?.uri ?? node.content?.url;
  if (uri) uris.add(uri);
  for (const content of node.contents ?? []) {
    const ref = content.uri ?? content.url;
    if (ref) uris.add(ref);
  }
  for (const child of node.children ?? []) collectUris(child, uris);
}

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

function normalizeTileMaterials(root: THREE.Object3D) {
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
      material.side = THREE.DoubleSide;
      material.needsUpdate = true;
    }
  });
}

export default function TilesRoute() {
  const previewRef = useRef<HTMLDivElement | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const requestRenderRef = useRef<() => void>(() => {});
  const loaderRef = useRef(new GLTFLoader());
  const loadedGroupRef = useRef<THREE.Group | null>(null);

  const [jobName, setJobName] = useState("AC20-Institute-Var-2");
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadedTileCount, setLoadedTileCount] = useState(0);
  const [applyZUpCorrection, setApplyZUpCorrection] = useState(false);

  useEffect(() => {
    const container = previewRef.current;
    if (!container) return;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xf8fafc);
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
      5000,
    );
    camera.position.set(12, 10, 12);

    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.25));
    renderer.setSize(container.clientWidth, container.clientHeight);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.NoToneMapping;
    container.append(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 2, 0);

    sceneRef.current = scene;
    cameraRef.current = camera;
    rendererRef.current = renderer;
    controlsRef.current = controls;

    let frame: number | null = null;
    const render = () => {
      if (frame !== null) return;
      frame = window.requestAnimationFrame(() => {
        frame = null;
        controls.update();
        renderer.render(scene, camera);
      });
    };
    requestRenderRef.current = render;

    const onResize = () => {
      if (!previewRef.current || !rendererRef.current || !cameraRef.current) return;
      const { clientWidth, clientHeight } = previewRef.current;
      rendererRef.current.setSize(clientWidth, clientHeight, false);
      cameraRef.current.aspect = clientWidth / clientHeight;
      cameraRef.current.updateProjectionMatrix();
      render();
    };

    controls.addEventListener("change", render);
    window.addEventListener("resize", onResize);
    render();

    return () => {
      controls.removeEventListener("change", render);
      window.removeEventListener("resize", onResize);
      if (frame !== null) window.cancelAnimationFrame(frame);
      disposeSceneContent(scene);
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

  const handleLoad = async () => {
    if (!sceneRef.current || !cameraRef.current || !controlsRef.current) return;
    setLoading(true);
    setError(null);
    setStatus("Fetching tileset.json...");
    setLoadedTileCount(0);

    try {
      if (!tilesetPath) throw new Error("Please provide an output folder name.");
      const response = await fetch(tilesetPath);
      if (!response.ok) throw new Error(`Failed to fetch tileset (${response.status})`);
      const tileset = (await response.json()) as TilesetDocument;
      const root = tileset.root;
      if (!root) throw new Error("Invalid tileset: missing root node");

      const uris = new Set<string>();
      collectUris(root, uris);
      const uriList = Array.from(uris).filter((uri) => uri.toLowerCase().endsWith(".glb"));
      if (uriList.length === 0) throw new Error("No .glb tile content found in tileset");

      if (loadedGroupRef.current) {
        sceneRef.current.remove(loadedGroupRef.current);
        disposeSceneContent(sceneRef.current);
      }
      const group = new THREE.Group();
      group.rotation.x = applyZUpCorrection ? -Math.PI / 2 : 0;
      loadedGroupRef.current = group;
      sceneRef.current.add(group);

      const tilesetBase = new URL(tilesetPath, window.location.href);
      const bounds = new THREE.Box3();
      let hasBounds = false;
      for (let i = 0; i < uriList.length; i += 1) {
        const uri = uriList[i];
        const absoluteUri = new URL(uri, tilesetBase).toString();
        setStatus(`Loading tile ${i + 1}/${uriList.length}`);
        const gltf = await loaderRef.current.loadAsync(absoluteUri);
        normalizeTileMaterials(gltf.scene);
        group.add(gltf.scene);
        const localBounds = new THREE.Box3().setFromObject(gltf.scene);
        if (!localBounds.isEmpty()) {
          bounds.union(localBounds);
          hasBounds = true;
        }
        setLoadedTileCount(i + 1);
        requestRenderRef.current();
      }

      if (hasBounds) {
        const center = bounds.getCenter(new THREE.Vector3());
        const size = bounds.getSize(new THREE.Vector3()).length() || 10;
        const distance = size * 0.75;
        cameraRef.current.position.set(center.x + distance, center.y + distance * 0.6, center.z + distance);
        controlsRef.current.target.copy(center);
        controlsRef.current.update();
      }
      requestRenderRef.current();
      setStatus("Tiles loaded.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load tileset");
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="page page-3d">
      <div ref={previewRef} className="preview preview-fullscreen" />
      <section className="floating-panel floating-panel-compact">
        <label className="picker picker-inline">
          <input
            type="text"
            value={jobName}
            onChange={(event) => setJobName(event.target.value)}
            placeholder="AC20-Institute-Var-2"
            disabled={loading}
          />
        </label>
        <label className="inline-option">
          <input
            type="checkbox"
            checked={applyZUpCorrection}
            onChange={(event) => setApplyZUpCorrection(event.target.checked)}
            disabled={loading}
          />
          <span>Apply Z-up to Y-up correction</span>
        </label>
        <button type="button" className="action" onClick={handleLoad} disabled={loading}>
          {loading ? "Loading..." : "Load Tileset"}
        </button>
        {status ? <p className="inline-note">{status}</p> : null}
        {loadedTileCount > 0 ? (
          <p className="inline-note">{`Loaded ${loadedTileCount.toLocaleString()} files`}</p>
        ) : null}
        {error ? <p className="error inline-note">{error}</p> : null}
      </section>
    </main>
  );
}
