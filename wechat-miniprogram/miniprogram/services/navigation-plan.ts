export const OVERVIEW_ROUTE = "pages/overview/overview";
export const DEVICE_ROUTE = "workspace/device/device";

export type NavigationPlan =
  | { kind: "stay" }
  | { kind: "back"; delta: number }
  | { kind: "push" | "replace" | "root"; url: string };

/** Reuse existing destinations so device and log switching cannot grow the stack. */
export function planNavigation(routes: string[], url: string): NavigationPlan {
  const route = url.split("?")[0].replace(/^\//, "");
  const index = routes.lastIndexOf(route);
  if (index === routes.length - 1 && index >= 0) return { kind: "stay" };
  if (index >= 0) return { kind: "back", delta: routes.length - 1 - index };
  if (route === OVERVIEW_ROUTE) return { kind: "root", url };
  // Different device profiles have different log routes, but share one detail level.
  const current = routes[routes.length - 1];
  const logRoute = (value: string | undefined) => !!value && /workspace\/(?:logs|infusion-logs|injection-logs)\//.test(value);
  return { kind: logRoute(current) && (logRoute(route) || route === DEVICE_ROUTE) ? "replace" : "push", url };
}
