import type { ConnectionState, WifiConnectionStateEvent } from "$lib/types";

export function reduceWifiConnectionState(
  current: ConnectionState,
  event: WifiConnectionStateEvent,
): ConnectionState {
  if (event.state === "warning") return current;
  return event.state === "error" ? "failed" : event.state;
}
