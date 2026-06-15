import { getStoreSnapshot, setThemeMode, subscribeStore } from "../../services/device-store";

Page({
  data: {
    snapshot: getStoreSnapshot(),
  },

  onLoad() {
    this.unsubscribe = subscribeStore((snapshot) => {
      this.setData({ snapshot });
    });
  },

  onUnload() {
    this.unsubscribe?.();
  },

  changeTheme(event: WechatMiniprogram.TouchEvent) {
    const value = event.currentTarget.dataset.theme;
    const theme = value === "dark" || value === "system" ? value : "light";
    setThemeMode(theme);
  },

  unsubscribe: undefined as undefined | (() => void),
});
