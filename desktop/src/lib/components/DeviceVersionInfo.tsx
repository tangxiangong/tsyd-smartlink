import type { DeviceProfile } from "$lib/device-kernel";
import { CPR_MODEL_NAME } from "$lib/device-identification";
import { useI18n } from "$lib/i18n-react";
import AppIcon from "./AppIcon";

type Props = {
  profile: DeviceProfile;
};

export default function DeviceVersionInfo({ profile }: Props) {
  const { t } = useI18n();
  const transport = profile.transport === "wifi" ? "Wi-Fi" : t("status.bluetooth");
  const fields = [
    [t("device.reportedFirmware"), profile.firmware || "--"],
    [t("device.protocol"), `V${profile.protocolVersion}`],
    [t("device.connection"), transport],
    [t("device.model"), profile.profileId === 1 ? CPR_MODEL_NAME : "--"],
    [t("device.productNumber"), profile.productNumber ?? t("device.unnumbered")],
  ];

  return (
    <section
      className="overflow-hidden rounded-box border border-base-300 bg-base-100"
      aria-label={t("device.versionInfo")}
    >
      <div className="flex items-center gap-2 border-b border-base-300 bg-base-200/55 px-3.5 py-2.5">
        <span className="grid size-7 place-items-center rounded-lg bg-primary/10 text-primary">
          <AppIcon name="info" className="size-4" />
        </span>
        <strong className="text-sm font-extrabold">{t("device.versionInfo")}</strong>
        <span className="ml-auto max-w-[45%] truncate text-xs font-semibold text-base-content/45">
          {profile.advertisedName || profile.alias}
        </span>
      </div>
      <dl className="m-0 grid grid-cols-2 sm:grid-cols-5">
        {fields.map(([label, value], index) => (
          <div
            key={label}
            className={`min-w-0 border-base-300 px-3.5 py-3 ${
              index % 2 === 0 ? "border-r border-base-300" : ""
            } ${index < 4 ? "border-b sm:border-b-0" : ""} ${
              index > 0 ? "sm:border-l" : ""
            } ${
              index < 4 ? "sm:border-r-0" : ""
            }`}
          >
            <dt className="text-[0.68rem] font-bold uppercase tracking-[0.08em] text-base-content/45">
              {label}
            </dt>
            <dd className="m-0 mt-1 truncate text-sm font-extrabold tabular-nums" title={value}>
              {value}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
