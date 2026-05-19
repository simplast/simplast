import * as THREE from "three";

export function disposeSceneContent(scene: THREE.Scene) {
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
