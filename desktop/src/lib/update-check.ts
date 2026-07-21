const RELEASE_API = "https://api.github.com/repos/tangxiangong/tsyd-smartlink/releases/latest";

function parts(version: string) {
  return version.replace(/^v/i, "").split("-")[0].split(".").map((part) => Number.parseInt(part, 10) || 0);
}

export function compareVersions(left: string, right: string) {
  const a = parts(left);
  const b = parts(right);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return difference > 0 ? 1 : -1;
  }
  return 0;
}

export type UpdateCheckResult = {
  currentVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
};

export async function checkForUpdates(currentVersion: string): Promise<UpdateCheckResult> {
  const response = await fetch(RELEASE_API, { headers: { Accept: "application/vnd.github+json" } });
  if (!response.ok) throw new Error(`GitHub release API returned ${response.status}`);
  const release = await response.json() as { tag_name?: string };
  if (!release.tag_name) throw new Error("Latest release has no tag");
  const latestVersion = release.tag_name.replace(/^v/i, "");
  return { currentVersion, latestVersion, updateAvailable: compareVersions(latestVersion, currentVersion) > 0 };
}
