export type TileStats = {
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

export type RuntimeRendererStats = {
  inFrustum: number;
  used: number;
  visible: number;
  active: number;
  downloading: number;
  parsing: number;
};

export type RuntimeDisplayStats = RuntimeRendererStats & {
  downloadedMB: number;
  cameraDistance: number;
  cameraNear: number;
  cameraFar: number;
  depthRangeRatio: number;
};

export type TilesLoadSettings = {
  errorTarget: number;
  maxDepth: number;
  parseQueueLimit: number;
  displayActiveTiles: boolean;
  loadSiblings: boolean;
  forceDoubleSidedMaterials: boolean;
};
