import type { PageKey } from "../../services/types";

const pages: Array<{ key: PageKey; label: string; icon: string; url: string }> = [
  { key: "connect", label: "连接", icon: "link", url: "/pages/connect/connect" },
  { key: "realtime", label: "监护", icon: "activity", url: "/pages/realtime/realtime" },
  { key: "records", label: "日志", icon: "clipboard-list", url: "/pages/records/records" },
  { key: "preferences", label: "设置", icon: "settings", url: "/pages/preferences/preferences" },
];

Component({
  properties: {
    active: {
      type: String,
      value: "connect",
    },
  },
  data: {
    pages,
  },
  methods: {
    navigate(event: WechatMiniprogram.TouchEvent) {
      const url = event.currentTarget.dataset.url as string;
      if (!url) return;
      wx.redirectTo({ url });
    },
  },
});
