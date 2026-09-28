import { expect, test } from "bun:test";
import { nativeMenuIds } from "../src/lib/native-menu-ids";

test("releasing a replaced or cancelled menu cannot delete live Tauri channels", () => {
  const old = nativeMenuIds();
  const live = nativeMenuIds();
  const cancelled = nativeMenuIds();
  const actions = ["about", "update", "sidebar", "theme-light", "locale-en"];
  const channels = new Map<string, () => string>();
  for (const action of actions) {
    channels.set(old(action), () => "old");
    channels.set(live(action), () => action);
    channels.set(cancelled(action), () => "cancelled");
  }
  // Matches Tauri's Menu Drop: channels.remove(item.id()).
  for (const action of actions) { channels.delete(old(action)); channels.delete(cancelled(action)); }
  for (const action of actions) expect(channels.get(live(action))?.()).toBe(action);
  expect(channels.size).toBe(actions.length);
});
