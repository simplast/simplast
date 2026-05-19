import type { TileStats } from "./types";

export async function fetchTileStats(statsPath: string): Promise<TileStats | null> {
  if (!statsPath) return null;
  try {
    const response = await fetch(statsPath, { cache: "no-cache" });
    if (!response.ok) return null;
    return (await response.json()) as TileStats;
  } catch {
    return null;
  }
}
