import { batch, cleanup, platform } from "nsh";
import { SmartLink } from "tsyd-smartlink/native";
import { configureRuntimeHost, type RuntimeHost } from "./lib/runtime-host";
import { flushRuntimeLogs, logError } from "./lib/runtime-log";

type Event = { name: string; payload: unknown };
type Response = { ok: true; value: unknown } | { ok: false; error: unknown };

/** NSH 命令与事件入口。Rust 持有设备运行状态，TSX 批量消费事件。 */
export function createRuntime() {
  const client = new SmartLink();
  const listeners = new Map<string, Set<(event: { payload: unknown }) => void>>();
  let stopped = false;
  let disposed = false;
  let shutdownTask: Promise<void> | undefined;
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
  const initialized = client.initialize();

  function shutdown() {
    shutdownTask ??= initialized.catch(() => undefined)
      .then(flushRuntimeLogs).catch(error => logError("diagnostics.flush.failed", error))
      .then(() => client.shutdown()).catch(error => logError("shutdown.failed", error));
    return shutdownTask;
  }
  function dispose() {
    disposed = true;
    client.dispose();
  }

  cleanup(() => {
    stopped = true;
    listeners.clear();
    if (platform.os === "ios" || platform.os === "android") {
      void shutdown().finally(dispose);
    } else {
      dispose();
    }
  });

  async function receiveEvents() {
    while (!stopped) {
      try {
        const events = await client.events() as Event[];
        if (stopped) return;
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
        if (stopped) return;
        logError("event.receive.failed", error);
        await new Promise<void>(resolve => setTimeout(resolve, 1000));
      }
    }
  }

  void receiveEvents();
  return { client, initialized, shutdown };
}
