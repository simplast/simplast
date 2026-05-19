import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { CAMERA_MAX_DISTANCE } from "./constants";

export type TilesViewerScene = {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  renderer: THREE.WebGLRenderer;
  controls: OrbitControls;
};

export function createTilesViewerScene(container: HTMLElement): TilesViewerScene {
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
  controls.target.set(0, 0, 0);

  return { scene, camera, renderer, controls };
}

export function bindControlsRenderHints(
  controls: OrbitControls,
  renderer: THREE.WebGLRenderer,
  onNeedsRender: () => void,
) {
  const setInteractivePixelRatio = (active: boolean) => {
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, active ? 0.9 : 1.25));
  };
  const onChange = () => onNeedsRender();
  const onStart = () => {
    onNeedsRender();
    setInteractivePixelRatio(true);
  };
  const onEnd = () => {
    onNeedsRender();
    setInteractivePixelRatio(false);
  };
  controls.addEventListener("change", onChange);
  controls.addEventListener("start", onStart);
  controls.addEventListener("end", onEnd);
  return () => {
    controls.removeEventListener("change", onChange);
    controls.removeEventListener("start", onStart);
    controls.removeEventListener("end", onEnd);
  };
}
