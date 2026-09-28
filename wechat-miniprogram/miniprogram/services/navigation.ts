import Taro from "@tarojs/taro";
import { createNavigator } from "./navigation-runtime";

export const WORKSPACE_TAB_EVENT = "smartlink:workspace-tab";
const navigator = createNavigator({
  routes: () => Taro.getCurrentPages().map((page) => page.route ?? ""),
  back: (delta) => Taro.navigateBack({ delta }),
  root: (url) => Taro.reLaunch({ url }),
  replace: (url) => Taro.redirectTo({ url }),
  push: (url) => Taro.navigateTo({ url }),
  selectTab: (tab) => Taro.eventCenter.trigger(WORKSPACE_TAB_EVENT, tab),
});

export const navigateApp = navigator.navigate;
export const goBack = navigator.back;
