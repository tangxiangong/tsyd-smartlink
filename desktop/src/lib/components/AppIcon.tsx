import type { CSSProperties, HTMLAttributes } from "react";

export type AppIconName = "settings" | "chevron-left" | "devices" | "device" | "cpr-device" | "infusion-pump" | "injection-pump" | "plus" | "sliders" | "bluetooth" | "wifi" | "search" | "close" | "disconnect" | "trash" | "arrow" | "sidebar" | "info" | "language" | "sun" | "moon" | "system" | "refresh" | "update" | "file-down";

type Props = HTMLAttributes<HTMLSpanElement> & { name: AppIconName };

export default function AppIcon({ name, className = "size-5", style, ...props }: Props) {
  const maskStyle: CSSProperties = {
    WebkitMaskImage: `url('/icons/${name}.svg')`,
    WebkitMaskPosition: "center",
    WebkitMaskRepeat: "no-repeat",
    WebkitMaskSize: "contain",
    maskImage: `url('/icons/${name}.svg')`,
    maskPosition: "center",
    maskRepeat: "no-repeat",
    maskSize: "contain",
    ...style,
  };

  return (
    <span
      aria-hidden="true"
      className={`inline-block shrink-0 bg-current ${className}`}
      style={maskStyle}
      {...props}
    />
  );
}
