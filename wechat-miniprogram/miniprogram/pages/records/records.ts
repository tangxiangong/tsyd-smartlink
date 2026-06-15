import { getStoreSnapshot, subscribeStore } from "../../services/device-store";

Page({
  data: {
    snapshot: getStoreSnapshot(),
    filteredLogs: getStoreSnapshot().logs,
    query: "",
    startDate: "",
    endDate: "",
    levelOptions: ["全部级别", "INFO", "WARN", "ERROR", "DEBUG"],
    levelIndex: 0,
    moduleOptions: ["全部模块"],
    moduleIndex: 0,
    eventOptions: ["全部事件"],
    eventIndex: 0,
  },

  onLoad() {
    this.unsubscribe = subscribeStore((snapshot) => {
      this.setData({
        snapshot,
        moduleOptions: ["全部模块", ...Array.from(new Set(snapshot.logs.map((log) => log.module)))],
        eventOptions: ["全部事件", ...Array.from(new Set(snapshot.logs.map((log) => log.event)))],
      });
      this.applyFilters();
    });
  },

  onUnload() {
    this.unsubscribe?.();
  },

  copyLogs() {
    const logs = this.data.filteredLogs;
    if (logs.length === 0) {
      wx.showToast({ title: "暂无日志", icon: "none" });
      return;
    }
    const text = logs.map((log) => `${log.date} ${log.time} ${log.level} ${log.module} ${log.summary}`).join("\n");
    wx.setClipboardData({ data: text });
  },

  clear() {
    this.setData({
      query: "",
      startDate: "",
      endDate: "",
      levelIndex: 0,
      moduleIndex: 0,
      eventIndex: 0,
    });
    this.applyFilters();
  },

  onQueryInput(event: WechatMiniprogram.Input) {
    this.setData({ query: String(event.detail.value ?? "") });
    this.applyFilters();
  },

  onStartDateChange(event: WechatMiniprogram.PickerChange) {
    this.setData({ startDate: String(event.detail.value ?? "") });
    this.applyFilters();
  },

  onEndDateChange(event: WechatMiniprogram.PickerChange) {
    this.setData({ endDate: String(event.detail.value ?? "") });
    this.applyFilters();
  },

  onLevelChange(event: WechatMiniprogram.PickerChange) {
    this.setData({ levelIndex: Number(event.detail.value) || 0 });
    this.applyFilters();
  },

  onModuleChange(event: WechatMiniprogram.PickerChange) {
    this.setData({ moduleIndex: Number(event.detail.value) || 0 });
    this.applyFilters();
  },

  onEventChange(event: WechatMiniprogram.PickerChange) {
    this.setData({ eventIndex: Number(event.detail.value) || 0 });
    this.applyFilters();
  },

  applyFilters() {
    const query = this.data.query.trim().toLowerCase();
    const level = this.data.levelIndex === 0 ? "" : this.data.levelOptions[this.data.levelIndex];
    const module = this.data.moduleIndex === 0 ? "" : this.data.moduleOptions[this.data.moduleIndex];
    const event = this.data.eventIndex === 0 ? "" : this.data.eventOptions[this.data.eventIndex];
    const filteredLogs = this.data.snapshot.logs.filter((log) => {
      const source = [log.date, log.time, log.level, log.module, log.event, log.summary, log.rawText].join(" ").toLowerCase();
      return (
        (!query || source.includes(query)) &&
        (!this.data.startDate || log.date >= this.data.startDate) &&
        (!this.data.endDate || log.date <= this.data.endDate) &&
        (!level || log.level === level) &&
        (!module || log.module === module) &&
        (!event || log.event === event)
      );
    });
    this.setData({ filteredLogs });
  },

  unsubscribe: undefined as undefined | (() => void),
});
