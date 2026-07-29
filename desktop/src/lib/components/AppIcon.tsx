import type { SVGProps } from "react";

export type AppIconName = "devices" | "device" | "cpr-device" | "plus" | "sliders" | "bluetooth" | "wifi" | "search" | "close" | "disconnect" | "trash" | "arrow" | "info" | "language" | "sun" | "moon" | "system" | "refresh" | "update";

type Props = SVGProps<SVGSVGElement> & { name: AppIconName };

const paths: Record<AppIconName, React.ReactNode> = {
  devices: <><rect x="3" y="4" width="18" height="13" rx="3" /><path d="M8 21h8M12 17v4" /><path d="M7 8h4M7 11h7" /><circle cx="17" cy="10" r="1.5" /></>,
  device: <><rect x="5" y="2.5" width="14" height="19" rx="3" /><path d="M8.5 7h7M8.5 11h4" /><circle cx="15.5" cy="15.5" r="1.5" /><path d="M9 18h2" /></>,
  "cpr-device": <><path d="M19 14c1.5-1.5 3-3.2 3-5.5A5.5 5.5 0 0 0 16.5 3C14.7 3 13.5 3.5 12 5 10.5 3.5 9.3 3 7.5 3A5.5 5.5 0 0 0 2 8.5C2 10.8 3.5 12.5 5 14l7 7Z" /><path d="M3.2 12H8l1.3-2.5 2.4 6 2.1-7 1.7 3.5h5.3" /></>,
  plus: <><path d="M12 5v14M5 12h14" /></>,
  sliders: <><path d="M4 7h10M18 7h2M4 17h2M10 17h10" /><circle cx="16" cy="7" r="2" /><circle cx="8" cy="17" r="2" /></>,
  bluetooth: <path d="m7 7 10 10-5 4V3l5 4L7 17" />,
  wifi: <><path d="M3 9.5a14 14 0 0 1 18 0M6.5 13a9 9 0 0 1 11 0M10 16.5a4 4 0 0 1 4 0" /><circle cx="12" cy="20" r=".6" fill="currentColor" stroke="none" /></>,
  search: <><circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 4.5 4.5" /></>,
  close: <><path d="m6 6 12 12M18 6 6 18" /></>,
  disconnect: <><path d="m10 7-5 5 5 5M5 12h10" /><path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3" /></>,
  trash: <><path d="M4 6h16M9 6V4h6v2" /><path d="m6.5 6 .8 13.5c.1.9.8 1.5 1.7 1.5h6c.9 0 1.6-.6 1.7-1.5L17.5 6" /><path d="M10 10v7M14 10v7" /></>,
  arrow: <><path d="M5 12h14M14 7l5 5-5 5" /></>,
  info: <><circle cx="12" cy="12" r="8" /><path d="M12 11v5" /><path d="M12 8h.01" /></>,
  language: <><circle cx="12" cy="12" r="8" /><path d="M4.5 12h15M12 4c2.1 2.2 3.2 4.9 3.2 8s-1.1 5.8-3.2 8M12 4c-2.1 2.2-3.2 4.9-3.2 8s1.1 5.8 3.2 8" /></>,
  sun: <><circle cx="12" cy="12" r="3.5" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></>,
  moon: <path d="M20 15.5A8.5 8.5 0 0 1 8.5 4 8.5 8.5 0 1 0 20 15.5Z" />,
  system: <><rect x="4" y="5" width="16" height="11" rx="2" /><path d="M9 20h6M12 16v4" /></>,
  refresh: <><path d="M20 7v5h-5M4 17v-5h5" /><path d="M5.7 8.4A7.5 7.5 0 0 1 18.4 6L20 8M4 16l1.6 2a7.5 7.5 0 0 0 12.7-2.4" /></>,
  update: <><circle cx="12" cy="12" r="8" /><path d="M12 7v9M8.5 12.5 12 16l3.5-3.5" /></>,
};

export default function AppIcon({ name, className = "size-5", ...props }: Props) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={className} {...props}>
      {paths[name]}
    </svg>
  );
}
