import { describe, expect, test } from "bun:test";
import {
  initialDownloadProgress,
  reduceDownloadProgress,
} from "../src/lib/update-check";

describe("reduceDownloadProgress", () => {
  test("tracks a download with a known content length", () => {
    const started = reduceDownloadProgress(initialDownloadProgress, {
      event: "Started",
      data: { contentLength: 1_000 },
    });
    const progressing = reduceDownloadProgress(started, {
      event: "Progress",
      data: { chunkLength: 250 },
    });
    const finished = reduceDownloadProgress(progressing, { event: "Finished" });

    expect(progressing).toEqual({
      downloadedBytes: 250,
      totalBytes: 1_000,
      percent: 25,
      finished: false,
    });
    expect(finished).toEqual({
      downloadedBytes: 1_000,
      totalBytes: 1_000,
      percent: 100,
      finished: true,
    });
  });

  test("keeps progress indeterminate when the server omits content length", () => {
    const started = reduceDownloadProgress(initialDownloadProgress, {
      event: "Started",
      data: {},
    });
    const progressing = reduceDownloadProgress(started, {
      event: "Progress",
      data: { chunkLength: 512 },
    });

    expect(progressing.percent).toBeNull();
    expect(progressing.downloadedBytes).toBe(512);
  });
});
