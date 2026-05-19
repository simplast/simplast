import * as THREE from "three";

export function normalizeTileMaterials(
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
      material.side = forceDoubleSided ? THREE.DoubleSide : THREE.FrontSide;
      material.needsUpdate = true;
    }
  });
}
