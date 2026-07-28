import { useEffect, useState } from "react";
import { getAppSnapshot, subscribeAppStore } from "./app-store";

export function useAppStore() {
  const [snapshot, setSnapshot] = useState(getAppSnapshot);
  useEffect(() => subscribeAppStore(setSnapshot), []);
  return snapshot;
}
