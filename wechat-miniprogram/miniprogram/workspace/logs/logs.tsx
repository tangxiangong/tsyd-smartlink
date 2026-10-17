import { useEffect } from "react";
import { navigateApp } from "../../services/navigation";

/** Compatibility entry: all device tabs now live on the device page. */
export default function LogsPage() {
  useEffect(() => { void navigateApp("/workspace/device/device?tab=logs"); }, []);
  return null;
}
