/** Tauri removes event channels by item ID when an old menu is dropped. */
export function nativeMenuIds(): (action: string) => string {
  const generation = crypto.randomUUID();
  return (action) => `smartlink-${generation}-${action}`;
}
