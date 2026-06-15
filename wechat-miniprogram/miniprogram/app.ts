import { hydrateStore } from "./services/device-store";

App<IAppOption>({
  globalData: {},
  onLaunch() {
    hydrateStore();
  },
});
