export function getTilesetPath(jobName: string): string {
  const name = jobName.trim();
  if (!name) return "";
  return `/outputs/${name}/tileset.json`;
}

export function getStatsPath(jobName: string): string {
  const name = jobName.trim();
  if (!name) return "";
  return `/outputs/${name}/stats.json`;
}
