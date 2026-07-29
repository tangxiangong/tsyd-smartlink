import { useI18n } from "$lib/i18n-react";
import { rssiSignal, type SignalLevel } from "$lib/signal";

type Props = {
  rssi?: number;
  className?: string;
};

const activeBars: Record<SignalLevel, number> = {
  unknown: 0,
  weak: 1,
  medium: 2,
  strong: 3,
};

const tone: Record<SignalLevel, string> = {
  unknown: "text-base-content/35",
  weak: "text-error",
  medium: "text-warning",
  strong: "text-success",
};

export default function SignalIndicator({
  rssi,
  className = "size-5",
}: Props) {
  const { t } = useI18n();
  const signal = rssiSignal(rssi);
  const label = {
    unknown: t("connection.signalUnknown"),
    weak: t("connection.signalWeak"),
    medium: t("connection.signalMedium"),
    strong: t("connection.signalStrong"),
  }[signal];
  const filled = activeBars[signal];

  return (
    <span
      className={`inline-grid shrink-0 place-items-center ${tone[signal]}`}
      role="img"
      aria-label={label}
      title={label}
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        aria-hidden="true"
        className={className}
      >
        {[
          { x: 4, top: 16 },
          { x: 12, top: 10 },
          { x: 20, top: 4 },
        ].map((bar, index) => (
          <path
            key={bar.x}
            d={`M${bar.x} 20V${bar.top}`}
            opacity={index < filled ? 1 : 0.2}
          />
        ))}
      </svg>
    </span>
  );
}
