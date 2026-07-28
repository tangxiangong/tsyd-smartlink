import type { SVGProps } from "react";

export type AppIconName = "devices" | "device" | "plus" | "sliders" | "bluetooth" | "wifi" | "search" | "close" | "unplug" | "trash" | "arrow" | "info" | "sun" | "moon" | "system" | "refresh";

type Props = SVGProps<SVGSVGElement> & { name: AppIconName };

const paths: Record<AppIconName, React.ReactNode> = {
  devices: <><rect x="3" y="4" width="18" height="13" rx="3" /><path d="M8 21h8M12 17v4" /><path d="M7 8h4M7 11h7" /><circle cx="17" cy="10" r="1.5" /></>,
  device: <><rect x="5" y="2.5" width="14" height="19" rx="3" /><path d="M8.5 7h7M8.5 11h4" /><circle cx="15.5" cy="15.5" r="1.5" /><path d="M9 18h2" /></>,
  plus: <><path d="M12 5v14M5 12h14" /></>,
  sliders: <><path d="M4 7h10M18 7h2M4 17h2M10 17h10" /><circle cx="16" cy="7" r="2" /><circle cx="8" cy="17" r="2" /></>,
  bluetooth: <path d="m7 7 10 10-5 4V3l5 4L7 17" />,
  wifi: <><path d="M3 9.5a14 14 0 0 1 18 0M6.5 13a9 9 0 0 1 11 0M10 16.5a4 4 0 0 1 4 0" /><circle cx="12" cy="20" r=".6" fill="currentColor" stroke="none" /></>,
  search: <><circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 4.5 4.5" /></>,
  close: <><path d="m6 6 12 12M18 6 6 18" /></>,
  unplug: <><path d="m8 12-3 3 4 4 3-3M16 12l3-3-4-4-3 3M9 15l6-6" /><path d="M5 5l14 14" /></>,
  trash: <><path d="M4 7h16M9 7V4h6v3M7 7l1 13h8l1-13" /><path d="M10 11v5M14 11v5" /></>,
  arrow: <><path d="M5 12h14M14 7l5 5-5 5" /></>,
  info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v6" /><path d="M12 7.5h.01" /></>,
  sun: <><circle cx="12" cy="12" r="3.5" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></>,
  moon: <path d="M20 15.5A8.5 8.5 0 0 1 8.5 4 8.5 8.5 0 1 0 20 15.5Z" />,
  system: <><rect x="3" y="4" width="18" height="14" rx="2.5" /><path d="M8 22h8M12 18v4" /></>,
  refresh: <><path d="M20 11a8 8 0 0 0-14.5-4.5L3 9" /><path d="M3 4v5h5M4 13a8 8 0 0 0 14.5 4.5L21 15" /><path d="M21 20v-5h-5" /></>,
};

export default function AppIcon({ name, className = "size-5", ...props }: Props) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={className} {...props}>
      {paths[name]}
    </svg>
  );
}
