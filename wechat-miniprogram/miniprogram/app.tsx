import type { PropsWithChildren } from "react";
import { useLaunch } from "@tarojs/taro";
import { hydrateAppStore } from "./state/app-store";
import "./app.css";

export default function App({ children }: PropsWithChildren) {
  useLaunch(() => {
    hydrateAppStore();
  });

  return children;
}
