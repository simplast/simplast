import type { RuntimeDisplayStats, TileStats } from "./types";

export type TilesDebugPanelProps = {
  visible: boolean;
  jobName: string;
  loading: boolean;
  status: string | null;
  error: string | null;
  loadedTileCount: number;
  tileStats: TileStats | null;
  runtimeStats: RuntimeDisplayStats | null;
  applyZUpCorrection: boolean;
  errorTarget: number;
  parseQueueLimit: number;
  loadSiblings: boolean;
  autoPrefetchWhenIdle: boolean;
  displayActiveTiles: boolean;
  forceDoubleSidedMaterials: boolean;
  onJobNameChange: (name: string) => void;
  onApplyZUpChange: (checked: boolean) => void;
  onErrorTargetChange: (value: number) => void;
  onParseQueueLimitChange: (value: number) => void;
  onLoadSiblingsChange: (checked: boolean) => void;
  onAutoPrefetchChange: (checked: boolean) => void;
  onDisplayActiveTilesChange: (checked: boolean) => void;
  onForceDoubleSidedChange: (checked: boolean) => void;
  onResetCamera: () => void;
  onLoad: () => void;
};

export function TilesDebugPanel({
  visible,
  jobName,
  loading,
  status,
  error,
  loadedTileCount,
  tileStats,
  runtimeStats,
  applyZUpCorrection,
  errorTarget,
  parseQueueLimit,
  loadSiblings,
  autoPrefetchWhenIdle,
  displayActiveTiles,
  forceDoubleSidedMaterials,
  onJobNameChange,
  onApplyZUpChange,
  onErrorTargetChange,
  onParseQueueLimitChange,
  onLoadSiblingsChange,
  onAutoPrefetchChange,
  onDisplayActiveTilesChange,
  onForceDoubleSidedChange,
  onResetCamera,
  onLoad,
}: TilesDebugPanelProps) {
  return (
    <section
      className={`floating-panel floating-panel-compact${visible ? "" : " tiles-debug-panel-hidden"}`}
    >
      <label className="picker picker-inline">
        <input
          type="text"
          value={jobName}
          onChange={(event) => onJobNameChange(event.target.value)}
          placeholder="td"
          disabled={loading}
        />
      </label>
      <label className="inline-option">
        <input
          type="checkbox"
          checked={applyZUpCorrection}
          onChange={(event) => onApplyZUpChange(event.target.checked)}
          disabled={loading}
        />
        <span>Apply Z-up to Y-up correction</span>
      </label>
      <label className="picker picker-inline">
        <span className="inline-note">Error target</span>
        <input
          type="number"
          min="1"
          max="64"
          value={errorTarget}
          onChange={(event) => onErrorTargetChange(Number(event.target.value) || 8)}
          disabled={loading}
        />
      </label>
      <label className="picker picker-inline">
        <span className="inline-note">Max jobs</span>
        <input
          type="number"
          min="1"
          max="64"
          value={parseQueueLimit}
          onChange={(event) => onParseQueueLimitChange(Math.max(1, Number(event.target.value) || 4))}
          disabled={loading}
        />
      </label>
      <label className="inline-option">
        <input
          type="checkbox"
          checked={loadSiblings}
          onChange={(event) => onLoadSiblingsChange(event.target.checked)}
          disabled={loading}
        />
        <span>Load sibling tiles</span>
      </label>
      <label className="inline-option">
        <input
          type="checkbox"
          checked={autoPrefetchWhenIdle}
          onChange={(event) => onAutoPrefetchChange(event.target.checked)}
          disabled={loading}
        />
        <span>Auto prefetch when idle</span>
      </label>
      <label className="inline-option">
        <input
          type="checkbox"
          checked={displayActiveTiles}
          onChange={(event) => onDisplayActiveTilesChange(event.target.checked)}
          disabled={loading}
        />
        <span>Display active tiles (debug)</span>
      </label>
      <label className="inline-option">
        <input
          type="checkbox"
          checked={forceDoubleSidedMaterials}
          onChange={(event) => onForceDoubleSidedChange(event.target.checked)}
          disabled={loading}
        />
        <span>Force double-sided materials (debug)</span>
      </label>
      <button type="button" className="action" onClick={onResetCamera} disabled={loading}>
        Reset camera
      </button>
      <button type="button" className="action" onClick={onLoad} disabled={loading}>
        {loading ? "Loading..." : "Load Tileset"}
      </button>
      {status ? <p className="inline-note">{status}</p> : null}
      {loadedTileCount > 0 ? (
        <p className="inline-note">{`Loaded ${loadedTileCount.toLocaleString()} files`}</p>
      ) : null}
      {tileStats?.tile_summary ? (
        <p className="inline-note">
          {`Tiles ${tileStats.tile_summary.count?.toLocaleString() ?? "?"}, total ${
            tileStats.tile_summary.total_mb ?? "?"
          } MB, median ${tileStats.tile_summary.median_mb ?? "?"} MB, max ${
            tileStats.tile_summary.max_mb ?? "?"
          } MB`}
        </p>
      ) : null}
      {runtimeStats ? (
        <details className="metrics">
          <summary>Renderer stats</summary>
          <ul>
            <li>{`Frustum: ${runtimeStats.inFrustum} / used: ${runtimeStats.used} / visible: ${runtimeStats.visible}`}</li>
            <li>{`Active: ${runtimeStats.active} / downloading: ${runtimeStats.downloading} / parsing: ${runtimeStats.parsing}`}</li>
            <li>{`Downloaded: ${runtimeStats.downloadedMB.toFixed(1)} MB`}</li>
            <li>{`Camera distance: ${runtimeStats.cameraDistance.toFixed(1)}`}</li>
            <li>{`Near/Far: ${runtimeStats.cameraNear.toFixed(3)} / ${runtimeStats.cameraFar.toFixed(1)} (x${runtimeStats.depthRangeRatio.toFixed(0)})`}</li>
          </ul>
        </details>
      ) : null}
      {error ? <p className="error inline-note">{error}</p> : null}
    </section>
  );
}
