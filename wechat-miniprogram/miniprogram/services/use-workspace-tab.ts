import { useEffect, useState } from "react";
import Taro from "@tarojs/taro";
import { WORKSPACE_TAB_EVENT } from "./navigation";

export function useWorkspaceTab() {
  const [tab, setTab] = useState<"monitor" | "device">(() =>
    Taro.getCurrentInstance().router?.params.tab === "device" ? "device" : "monitor");
  useEffect(() => {
    const select = (value: "monitor" | "device") => setTab(value);
    Taro.eventCenter.on(WORKSPACE_TAB_EVENT, select);
    return () => { Taro.eventCenter.off(WORKSPACE_TAB_EVENT, select); };
  }, []);
  return [tab, setTab] as const;
}
