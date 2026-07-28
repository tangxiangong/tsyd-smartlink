import { describe, expect, test } from "bun:test";
import {
  initialConnectionFeedback,
  reduceConnectionFeedback,
} from "../src/lib/connection-feedback";

describe("reduceConnectionFeedback", () => {
  test("clears the previous error when a new connection flow starts", () => {
    const failed = reduceConnectionFeedback(initialConnectionFeedback, {
      type: "report",
      generation: 0,
      source: "connection-flow",
      message: "旧错误",
    });
    const restarted = reduceConnectionFeedback(failed, {
      type: "reset",
      generation: 1,
    });

    expect(restarted).toEqual({ generation: 1, message: null });
  });

  test("ignores errors returned by an older connection flow", () => {
    const restarted = reduceConnectionFeedback(initialConnectionFeedback, {
      type: "reset",
      generation: 2,
    });
    const staleResult = reduceConnectionFeedback(restarted, {
      type: "report",
      generation: 1,
      source: "connection-flow",
      message: "旧错误",
    });

    expect(staleResult).toBe(restarted);
  });

  test("does not surface an existing session error in the add-device flow", () => {
    const sessionError = reduceConnectionFeedback(initialConnectionFeedback, {
      type: "report",
      generation: 0,
      source: "session",
      message: "已有设备连接中断",
    });

    expect(sessionError).toBe(initialConnectionFeedback);
  });
});
