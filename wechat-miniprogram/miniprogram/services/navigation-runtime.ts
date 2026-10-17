import { DEVICE_ROUTE, OVERVIEW_ROUTE, planNavigation } from "./navigation-plan";

type Driver = {
  routes: () => string[];
  back: (delta: number) => Promise<unknown>;
  root: (url: string) => Promise<unknown>;
  replace: (url: string) => Promise<unknown>;
  push: (url: string) => Promise<unknown>;
  selectTab: (tab: "monitor" | "device" | "logs") => void;
};

export function createNavigator(driver: Driver) {
  let pending: Promise<void> | null = null;
  function once(action: () => Promise<void>): Promise<void> {
    if (pending) return pending;
    pending = Promise.resolve().then(action).finally(() => { pending = null; });
    return pending;
  }
  return {
    navigate(url: string, onArrive?: () => void): Promise<void> {
      return once(async () => {
        const plan = planNavigation(driver.routes(), url);
        switch (plan.kind) {
          case "back": await driver.back(plan.delta); break;
          case "root": await driver.root(plan.url); break;
          case "replace": await driver.replace(plan.url); break;
          case "push": await driver.push(plan.url); break;
        }
        // A departing profile-specific log page must not see the new selection.
        onArrive?.();
        const tab = /[?&]tab=(monitor|device|logs)(?:&|$)/.exec(url)?.[1];
        if ((tab === "monitor" || tab === "device" || tab === "logs") && (plan.kind === "back" || plan.kind === "stay")) {
          driver.selectTab(tab);
        }
      });
    },
    back(page: string): Promise<void> {
      return once(async () => {
        if (driver.routes().length > 1) await driver.back(1);
        else await driver.replace(`/${page === "logs" ? DEVICE_ROUTE : OVERVIEW_ROUTE}`);
      });
    },
  };
}
