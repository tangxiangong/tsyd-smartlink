import { Text, View } from "@tarojs/components";
import "./signal-indicator.css";

export type SignalLevel = "unknown" | "weak" | "medium" | "strong";

const activeBars: Record<SignalLevel, number> = {
  unknown: 0,
  weak: 1,
  medium: 2,
  strong: 3,
};

const labels: Record<SignalLevel, string> = {
  unknown: "信号未知",
  weak: "信号弱",
  medium: "信号中等",
  strong: "信号强",
};

export function SignalIndicator({
  rssi,
  level,
  className = "",
}: {
  rssi?: number;
  level?: SignalLevel;
  className?: string;
}) {
  const signal = level ?? rssiSignal(rssi);
  const filled = activeBars[signal];

  return (
    <View
      className={`signal-indicator signal-${signal} ${className}`}
      role="img"
      aria-label={labels[signal]}
    >
      {[0, 1, 2].map((index) => (
        <View
          className={`signal-bar signal-bar-${index + 1} ${index < filled ? "signal-bar-active" : ""}`}
          key={index}
        />
      ))}
      <Text className="signal-accessible-label">{labels[signal]}</Text>
    </View>
  );
}

function rssiSignal(rssi?: number): SignalLevel {
  if (rssi === undefined || !Number.isFinite(rssi)) return "unknown";
  if (rssi >= -65) return "strong";
  if (rssi >= -80) return "medium";
  return "weak";
}
