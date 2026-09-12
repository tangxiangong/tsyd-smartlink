import type { DeviceType } from "$lib/device-identification";
import AppIcon from "./AppIcon";

type Props = {
  type: DeviceType;
  className?: string;
};

export default function DeviceTypeIcon({
  type,
  className = "size-6",
}: Props) {
  return (
    <AppIcon
      name={
        type === "cpr"
          ? "cpr-device"
          : (type === "infusionPump" || type === "injectionPump")
            ? "infusion-pump"
            : "device"
      }
      className={className}
    />
  );
}
