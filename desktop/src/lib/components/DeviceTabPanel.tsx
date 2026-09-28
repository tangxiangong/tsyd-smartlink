import type { ReactNode } from "react";
import type { DeviceWorkspaceTab } from "./DeviceWorkspaceHeader";

export default function DeviceTabPanel({ groupId, name, activeTab, children }: {
  groupId: string;
  name: DeviceWorkspaceTab;
  activeTab: DeviceWorkspaceTab;
  children: ReactNode;
}) {
  const active = name === activeTab;
  return (
    <div id={`${groupId}-panel-${name}`} role="tabpanel" aria-labelledby={`${groupId}-tab-${name}`}
      hidden={!active} className={active ? "" : "hidden"} tabIndex={active ? 0 : -1}>
      {children}
    </div>
  );
}
