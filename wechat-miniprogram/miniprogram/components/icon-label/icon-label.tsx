import { Text, View } from "@tarojs/components";
import { AppIcon, type AppIconName, type AppIconTone } from "../app-icon/app-icon";
import "./icon-label.css";

export function IconLabel({
  icon,
  label,
  tone = "content",
  stacked = false,
  iconPosition = "start",
  iconClassName = "",
  labelClassName = "",
  className = "",
}: {
  icon: AppIconName;
  label: string;
  tone?: AppIconTone;
  stacked?: boolean;
  iconPosition?: "start" | "end";
  iconClassName?: string;
  labelClassName?: string;
  className?: string;
}) {
  const iconNode = <AppIcon name={icon} tone={tone} className={iconClassName} />;
  return (
    <View className={`icon-label ${stacked ? "icon-label-stacked" : ""} ${className}`.trim()}>
      {iconPosition === "start" && iconNode}
      <Text
        className={`icon-label-text ${labelClassName}`.trim()}
        maxLines={1}
        overflow="clip"
      >
        {label}
      </Text>
      {iconPosition === "end" && iconNode}
    </View>
  );
}
