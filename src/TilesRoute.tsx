import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import {
  DEFAULT_ERROR_TARGET,
  DEFAULT_JOB_NAME,
  DEFAULT_MAX_DEPTH,
  DEFAULT_PARSE_QUEUE_LIMIT,
} from "./tiles/constants";
import { TilesDebugPanel } from "./tiles/TilesDebugPanel";
import { useTilesRefs } from "./tiles/tilesRefs";
import type { RuntimeDisplayStats, TileStats } from "./tiles/types";
import { useTilesLoad } from "./tiles/useTilesLoad";
import { useTilesViewer } from "./tiles/useTilesViewer";

export default function TilesRoute() {
  const location = useLocation();
  const isManualTilesRoute = location.pathname === "/tiles";
  const previewRef = useRef<HTMLDivElement | null>(null);
  const refs = useTilesRefs();
  const hasAutoLoadedRef = useRef(false);

  const [jobName, setJobName] = useState(DEFAULT_JOB_NAME);
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadedTileCount, setLoadedTileCount] = useState(0);
  const [applyZUpCorrection, setApplyZUpCorrection] = useState(false);
  const [errorTarget, setErrorTarget] = useState(DEFAULT_ERROR_TARGET);
  const maxDepth = DEFAULT_MAX_DEPTH;
  const [parseQueueLimit, setParseQueueLimit] = useState(DEFAULT_PARSE_QUEUE_LIMIT);
  const [displayActiveTiles, setDisplayActiveTiles] = useState(false);
  const [forceDoubleSidedMaterials, setForceDoubleSidedMaterials] = useState(true);
  const [loadSiblings, setLoadSiblings] = useState(false);
  const [autoPrefetchWhenIdle, setAutoPrefetchWhenIdle] = useState(false);
  const [tileStats, setTileStats] = useState<TileStats | null>(null);
  const [runtimeStats, setRuntimeStats] = useState<RuntimeDisplayStats | null>(null);

  refs.autoPrefetchWhenIdleRef.current = autoPrefetchWhenIdle;

  const loadSettings = useMemo(
    () => ({
      errorTarget,
      maxDepth,
      parseQueueLimit,
      displayActiveTiles,
      loadSiblings,
      forceDoubleSidedMaterials,
    }),
    [errorTarget, maxDepth, parseQueueLimit, displayActiveTiles, loadSiblings, forceDoubleSidedMaterials],
  );

  const onRuntimeStats = useCallback((stats: RuntimeDisplayStats) => {
    setRuntimeStats(stats);
  }, []);

  const onPrefetchStatus = useCallback((message: string) => {
    setStatus(message);
  }, []);

  useTilesViewer({
    previewRef,
    refs,
    onRuntimeStats,
    onPrefetchStatus,
  });

  const {
    handleLoad,
    requestCameraFit,
    applyRotation,
    applyDisplayActiveTiles,
    applyForceDoubleSidedMaterials,
  } =
    useTilesLoad({
      jobName,
      applyZUpCorrection,
      settings: loadSettings,
      refs,
      setLoading,
      setError,
      setStatus,
      setLoadedTileCount,
      setTileStats,
      setRuntimeStats,
    });

  useEffect(() => {
    if (hasAutoLoadedRef.current) return;
    if (isManualTilesRoute) return;
    if (!refs.sceneRef.current || !refs.cameraRef.current || !refs.controlsRef.current) return;
    hasAutoLoadedRef.current = true;
    void handleLoad();
  }, [isManualTilesRoute, handleLoad, refs]);

  return (
    <main className="page page-3d">
      <div ref={previewRef} className="preview preview-fullscreen" />
      <TilesDebugPanel
        visible={isManualTilesRoute}
        jobName={jobName}
        loading={loading}
        status={status}
        error={error}
        loadedTileCount={loadedTileCount}
        tileStats={tileStats}
        runtimeStats={runtimeStats}
        applyZUpCorrection={applyZUpCorrection}
        errorTarget={errorTarget}
        parseQueueLimit={parseQueueLimit}
        loadSiblings={loadSiblings}
        autoPrefetchWhenIdle={autoPrefetchWhenIdle}
        displayActiveTiles={displayActiveTiles}
        forceDoubleSidedMaterials={forceDoubleSidedMaterials}
        onJobNameChange={setJobName}
        onApplyZUpChange={(checked) => {
          setApplyZUpCorrection(checked);
          applyRotation(checked);
        }}
        onErrorTargetChange={setErrorTarget}
        onParseQueueLimitChange={setParseQueueLimit}
        onLoadSiblingsChange={setLoadSiblings}
        onAutoPrefetchChange={setAutoPrefetchWhenIdle}
        onDisplayActiveTilesChange={(checked) => {
          setDisplayActiveTiles(checked);
          applyDisplayActiveTiles(checked);
        }}
        onForceDoubleSidedChange={(checked) => {
          setForceDoubleSidedMaterials(checked);
          applyForceDoubleSidedMaterials(checked);
        }}
        onResetCamera={requestCameraFit}
        onLoad={() => void handleLoad()}
      />
    </main>
  );
}
