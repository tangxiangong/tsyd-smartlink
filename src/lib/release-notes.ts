const hiddenReleaseNoteSections = new Set(["完整变更", "full changelog"]);
const redundantReleaseNoteHeadings = new Set(["更新公告", "release notes"]);
const semanticVersionPattern =
  /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const releaseVersionHeadingPattern =
  /^\s*#\s+TSYD SmartLink v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)\s*$/;

type ParsedSemanticVersion = {
  core: [number, number, number];
  prerelease: string[] | null;
};

type VersionedReleaseNotes = {
  version: string;
  lines: string[];
};

function parseSemanticVersion(version: string): ParsedSemanticVersion | null {
  const match = semanticVersionPattern.exec(version.trim().replace(/^v/, ""));
  if (!match) return null;
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4]?.split(".") ?? null,
  };
}

function comparePrereleaseIdentifiers(left: string, right: string) {
  const leftNumeric = /^\d+$/.test(left);
  const rightNumeric = /^\d+$/.test(right);
  if (leftNumeric && rightNumeric) return Number(left) - Number(right);
  if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1;
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function compareSemanticVersions(left: string, right: string) {
  const parsedLeft = parseSemanticVersion(left);
  const parsedRight = parseSemanticVersion(right);
  if (!parsedLeft || !parsedRight) return null;

  for (let index = 0; index < parsedLeft.core.length; index += 1) {
    const difference = parsedLeft.core[index] - parsedRight.core[index];
    if (difference !== 0) return difference;
  }

  if (!parsedLeft.prerelease && !parsedRight.prerelease) return 0;
  if (!parsedLeft.prerelease) return 1;
  if (!parsedRight.prerelease) return -1;
  const length = Math.max(parsedLeft.prerelease.length, parsedRight.prerelease.length);
  for (let index = 0; index < length; index += 1) {
    const leftIdentifier = parsedLeft.prerelease[index];
    const rightIdentifier = parsedRight.prerelease[index];
    if (leftIdentifier === undefined) return -1;
    if (rightIdentifier === undefined) return 1;
    const difference = comparePrereleaseIdentifiers(leftIdentifier, rightIdentifier);
    if (difference !== 0) return difference;
  }
  return 0;
}

function splitVersionedReleaseNotes(notes: string): VersionedReleaseNotes[] | null {
  const releases: VersionedReleaseNotes[] = [];
  let current: VersionedReleaseNotes | null = null;

  for (const line of notes.split(/\r?\n/)) {
    const heading = releaseVersionHeadingPattern.exec(line);
    if (heading) {
      if (current && current.version === heading[1]) {
        if (current.lines.every((existingLine) => !existingLine.trim())) {
          current.lines = [];
        }
        continue;
      }
      if (current) releases.push(current);
      current = { version: heading[1], lines: [] };
      continue;
    }
    if (!current) {
      if (line.trim()) return null;
      continue;
    }
    current.lines.push(line);
  }
  if (current) releases.push(current);
  return releases.length > 0 ? releases : null;
}

// 签名清单携带累积说明，跨版本更新时只展示比当前版本新的条目。
function releaseNotesAfterVersion(notes: string, currentVersion: string) {
  const releases = splitVersionedReleaseNotes(notes);
  if (!releases || !parseSemanticVersion(currentVersion)) return notes;

  const newerReleases = releases.filter((release) => {
    const comparison = compareSemanticVersions(release.version, currentVersion);
    return comparison !== null && comparison > 0;
  });
  const visibleReleases = newerReleases.length > 0 ? newerReleases : releases.slice(0, 1);
  const showVersionHeadings = visibleReleases.length > 1;
  return visibleReleases
    .map((release) => [
      ...(showVersionHeadings ? [`## v${release.version}`] : []),
      ...release.lines,
    ].join("\n").trim())
    .join("\n\n");
}

export function releaseNotesForDisplay(
  notes: string | null | undefined,
  currentVersion?: string,
) {
  if (!notes) return null;

  const visibleLines: string[] = [];
  let hiddenHeadingLevel: number | null = null;
  const relevantNotes = currentVersion
    ? releaseNotesAfterVersion(notes, currentVersion)
    : notes;

  for (const line of relevantNotes.split(/\r?\n/)) {
    const heading = line.match(/^\s*(#{1,6})\s+(.+?)\s*$/);
    if (heading) {
      const headingLevel = heading[1].length;
      if (hiddenHeadingLevel !== null && headingLevel <= hiddenHeadingLevel) {
        hiddenHeadingLevel = null;
      }
      if (hiddenReleaseNoteSections.has(heading[2].trim().toLowerCase())) {
        hiddenHeadingLevel = headingLevel;
        continue;
      }
      if (redundantReleaseNoteHeadings.has(heading[2].trim().toLowerCase())) {
        continue;
      }
    }

    if (hiddenHeadingLevel === null) visibleLines.push(line);
  }

  return visibleLines.join("\n").trim() || null;
}
