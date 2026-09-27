export type MobilePlatform = "ios" | "android" | "other";

export function mobilePlatform(platform: string, system = ""): MobilePlatform {
  if (platform.toLowerCase() === "ios" || /ios/i.test(system)) return "ios";
  if (platform.toLowerCase() === "android" || /android/i.test(system)) return "android";
  return "other";
}

export function navigationMetrics(platform: MobilePlatform, windowWidth: number, statusBarHeight: number,
  capsule?: { top: number; bottom: number; left: number; width: number; height: number }) {
  const minimum = platform === "android" ? 56 : 44;
  const valid = capsule && capsule.width > 0 && capsule.height > 0 &&
    capsule.top >= statusBarHeight && capsule.bottom > capsule.top &&
    capsule.left > 0 && capsule.left < windowWidth;
  return {
    statusBarHeight,
    navigationHeight: valid ? Math.max(minimum, capsule.bottom - statusBarHeight + capsule.top - statusBarHeight) : minimum,
    capsuleInset: valid ? windowWidth - capsule.left + 12 : 100,
  };
}
