import { Image, token } from "nsh";
import activity from "../../shared/assets/icons/activity.svg";
import alertTriangle from "../../shared/assets/icons/alert-triangle.svg";
import arrow from "../../shared/assets/icons/arrow.svg";
import bluetooth from "../../shared/assets/icons/bluetooth.svg";
import bolt from "../../shared/assets/icons/bolt.svg";
import check from "../../shared/assets/icons/check.svg";
import chevronLeft from "../../shared/assets/icons/chevron-left.svg";
import clipboardList from "../../shared/assets/icons/clipboard-list.svg";
import close from "../../shared/assets/icons/close.svg";
import cprDevice from "../../shared/assets/icons/cpr-device.svg";
import device from "../../shared/assets/icons/device.svg";
import devices from "../../shared/assets/icons/devices.svg";
import disconnect from "../../shared/assets/icons/disconnect.svg";
import download from "../../shared/assets/icons/download.svg";
import fileDown from "../../shared/assets/icons/file-down.svg";
import info from "../../shared/assets/icons/info.svg";
import infusionPump from "../../shared/assets/icons/infusion-pump.svg";
import injectionPump from "../../shared/assets/icons/injection-pump.svg";
import language from "../../shared/assets/icons/language.svg";
import menu from "../../shared/assets/icons/menu.svg";
import link from "../../shared/assets/icons/link.svg";
import moon from "../../shared/assets/icons/moon.svg";
import plus from "../../shared/assets/icons/plus.svg";
import refresh from "../../shared/assets/icons/refresh.svg";
import search from "../../shared/assets/icons/search.svg";
import settings from "../../shared/assets/icons/settings.svg";
import sidebar from "../../shared/assets/icons/sidebar.svg";
import sliders from "../../shared/assets/icons/sliders.svg";
import sun from "../../shared/assets/icons/sun.svg";
import system from "../../shared/assets/icons/system.svg";
import trash from "../../shared/assets/icons/trash.svg";
import update from "../../shared/assets/icons/update.svg";
import wifi from "../../shared/assets/icons/wifi.svg";

const assets = {
  activity,
  "alert-triangle": alertTriangle,
  arrow,
  bluetooth,
  bolt,
  check,
  "chevron-left": chevronLeft,
  "clipboard-list": clipboardList,
  close,
  "cpr-device": cprDevice,
  device,
  devices,
  disconnect,
  download,
  "file-down": fileDown,
  info,
  "infusion-pump": infusionPump,
  "injection-pump": injectionPump,
  language,
  menu,
  link,
  moon,
  plus,
  refresh,
  search,
  settings,
  sidebar,
  sliders,
  sun,
  system,
  trash,
  update,
  wifi,
};

export type AppIconName = keyof typeof assets;
export type Tone = "muted" | "primary" | "success" | "warning" | "destructive" | "info";
type IconTone = Tone | "foreground" | "primary-foreground" | "destructive-foreground";

/** Rust 界面和 TSX 控件使用同一份图标资产。 */
export function appIconAsset(name: AppIconName) {
  return assets[name];
}

/** 使用共享 SVG 和主题语义着色。按钮本身提供无障碍名称。 */
export function AppIcon(props: { name: AppIconName; size?: number; tone?: IconTone }) {
  const color = () => props.tone === "muted" ? token("muted-foreground") : token(props.tone ?? "foreground");
  return <Image src={appIconAsset(props.name)} class="shrink-0"
    style={{ width: props.size ?? 20, height: props.size ?? 20, tintColor: color() }} accessible={false} />;
}

export function deviceIcon(profileId: number | undefined): AppIconName {
  if (profileId === 1) return "cpr-device";
  if (profileId === 2) return "infusion-pump";
  if (profileId === 3) return "injection-pump";
  return "device";
}
