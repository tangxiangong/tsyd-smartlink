import type { DeviceProfile } from "$lib/device-kernel";
import { recognizedDeviceModelName } from "$lib/device-identification";
import { useI18n } from "$lib/i18n-react";
import AppIcon from "./AppIcon";

type Props = {
  profile: DeviceProfile;
  modelName?: string;
  connectionLabel?: string;
};

function formatVersion(value: string | number | null | undefined) {
  const normalized = String(value ?? "").trim();
  if (!normalized) return "--";
  return /^v/i.test(normalized) ? `V${normalized.slice(1)}` : `V${normalized}`;
}

export default function DeviceVersionInfo({ profile, modelName, connectionLabel }: Props) {
  const { t } = useI18n();
  const transport = connectionLabel ?? (profile.transport === "wifi" ? "Wi-Fi" : t("status.bluetooth"));
  const fields = [
    [t("device.reportedFirmware"), formatVersion(profile.firmware)],
    [t("device.protocol"), formatVersion(profile.protocolVersion)],
    [t("device.connection"), transport],
    [t("device.model"), modelName ?? recognizedDeviceModelName(profile.advertisedName, profile.profileId) ?? "--"],
    [t("device.productNumber"), profile.productNumber ?? t("device.unnumbered")],
  ];

  return (
    <section
      className="border-b border-base-300"
      aria-label={t("device.versionInfo")}
    >
      <div className="liquid-version-header flex items-center gap-3 border-b border-base-300 px-4 py-4 sm:px-5">
        <span className="grid size-9 place-items-center rounded-xl bg-primary/10 text-primary">
          <AppIcon name="info" className="size-4" />
        </span>
        <strong className="text-base font-extrabold">{t("device.versionInfo")}</strong>
        <span className="ml-auto max-w-[45%] truncate text-sm font-semibold text-base-content/45">
          {profile.advertisedName || profile.alias}
        </span>
      </div>
      <dl className="liquid-version-grid m-0 grid grid-cols-2 sm:grid-cols-5">
        {fields.map(([label, value], index) => (
          <div
            key={label}
            className={`min-w-0 border-base-300 px-4 py-5 sm:px-5 ${
              index % 2 === 0 ? "border-r border-base-300" : ""
            } ${index < 4 ? "border-b sm:border-b-0" : ""} ${
              index > 0 ? "sm:border-l" : ""
            } ${
              index < 4 ? "sm:border-r-0" : ""
            }`}
          >
            <dt className="text-xs font-bold uppercase tracking-[0.08em] text-base-content/45">
              {label}
            </dt>
            <dd className="m-0 mt-1.5 truncate text-base font-extrabold tabular-nums" title={value}>
              {value}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
