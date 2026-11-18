export type UnlistenFn = () => void;

export interface RuntimeHost {
  invoke<T>(command: string, args?: Record<string, unknown>): Promise<T>;
  listen<T>(event: string, listener: (event: { payload: T }) => void): Promise<UnlistenFn>;
  available(): boolean;
}

let host: RuntimeHost | undefined;

export function configureRuntimeHost(runtime: RuntimeHost) {
  host = runtime;
}

export function runtimeAvailable() {
  return host?.available() ?? false;
}

export function invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  return host?.invoke<T>(command, args) ?? Promise.reject(new Error("SmartLink runtime unavailable"));
}

export function listen<T>(event: string, listener: (event: { payload: T }) => void): Promise<UnlistenFn> {
  return host?.listen(event, listener) ?? Promise.reject(new Error("SmartLink runtime unavailable"));
}
