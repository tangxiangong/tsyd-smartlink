import { batch, cleanup } from "nsh";
import { SmartLink } from "tsyd-smartlink/native";
import { configureRuntimeHost, type RuntimeHost } from "./lib/runtime-host";
import { logError } from "./lib/runtime-log";

type Event = { name: string; payload: unknown };
type Response = { ok: true; value: unknown } | { ok: false; error: unknown };

/** NSH 命令与事件入口。Rust 持有设备运行状态，TSX 批量消费事件。 */
export function createRuntime() {
  const client = new SmartLink();
  const listeners = new Map<string, Set<(event: { payload: unknown }) => void>>();
  let disposed = false;
  const host: RuntimeHost = {
    available: () => !disposed,
    async invoke<T>(command: string, args?: Record<string, unknown>) {
      const response = await client.invoke(command, JSON.parse(JSON.stringify(args ?? {}))) as Response;
      if (!response.ok) throw response.error;
      return response.value as T;
    },
    async listen<T>(name: string, listener: (event: { payload: T }) => void) {
      const callback = ({ payload }: { payload: unknown }) => listener({ payload: payload as T });
      const callbacks = listeners.get(name) ?? new Set();
      callbacks.add(callback);
      listeners.set(name, callbacks);
      return () => {
        callbacks.delete(callback);
        if (callbacks.size === 0) listeners.delete(name);
      };
    },
  };
  configureRuntimeHost(host);
  cleanup(() => {
    disposed = true;
    listeners.clear();
    client.dispose();
  });

  async function receiveEvents() {
    while (!disposed) {
      try {
        const events = await client.events() as Event[];
        if (disposed) return;
        // 同一批遥测只触发一次重新计算，事件仍按设备发送顺序派发。
        batch(() => {
          for (const { name, payload } of events) {
            for (const listener of listeners.get(name) ?? []) {
              try { listener({ payload }); }
              catch (error) { logError("event.handler.failed", error); }
            }
          }
        });
      } catch (error) {
        if (disposed) return;
        logError("event.receive.failed", error);
        await new Promise<void>(resolve => setTimeout(resolve, 1000));
      }
    }
  }

  void receiveEvents();
  return client;
}
