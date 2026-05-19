import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import type { LoadingManager } from "three";

/** 0.3.x has no GLTFExtensionsPlugin; register a shared GLTFLoader on the tiles LoadingManager. */
export function configureTilesLoadingManager(manager: LoadingManager) {
  const loader = new GLTFLoader(manager);
  loader.setMeshoptDecoder(MeshoptDecoder);
  manager.addHandler(/\.(gltf|glb)$/i, loader);
}
