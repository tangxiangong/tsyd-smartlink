import { connectBleDevice, disconnectBleDevice, scanBleDevices } from "../../services/ble-client";
import { getStoreSnapshot, setConnecting, setDiscovering, setFailed, subscribeStore } from "../../services/device-store";
import type { BleDevice } from "../../services/types";

Page({
  data: {
    snapshot: getStoreSnapshot(),
    scanning: false,
    pendingDevice: null as BleDevice | null,
    aliasDraft: "",
  },

  onLoad() {
    this.unsubscribe = subscribeStore((snapshot) => {
      this.setData({ snapshot });
    });
  },

  onUnload() {
    this.unsubscribe?.();
  },

  async scan() {
    if (this.data.scanning) return;
    this.setData({ scanning: true });
    setDiscovering();
    try {
      await scanBleDevices();
    } catch (error) {
      setFailed(error instanceof Error ? error.message : String(error));
    } finally {
      this.setData({ scanning: false });
    }
  },

  async connect(event: WechatMiniprogram.TouchEvent) {
    const index = Number(event.currentTarget.dataset.index);
    const device = this.data.snapshot.devices[index] as BleDevice | undefined;
    if (!device) return;

    this.setData({
      pendingDevice: device,
      aliasDraft: device.alias || device.advertisedName,
    });
  },

  closeAliasDialog() {
    this.setData({ pendingDevice: null, aliasDraft: "" });
  },

  onAliasInput(event: WechatMiniprogram.Input) {
    this.setData({ aliasDraft: String(event.detail.value ?? "") });
  },

  async confirmAlias() {
    const device = this.data.pendingDevice;
    if (!device) return;
    const alias = this.data.aliasDraft.trim() || device.advertisedName;
    const nextDevice = { ...device, alias };

    setConnecting(nextDevice);
    try {
      this.closeAliasDialog();
      await connectBleDevice(nextDevice);
      wx.redirectTo({ url: "/pages/realtime/realtime" });
    } catch (error) {
      setFailed(error instanceof Error ? error.message : String(error));
    }
  },

  async disconnect() {
    await disconnectBleDevice();
  },

  noop() {},

  unsubscribe: undefined as undefined | (() => void),
});
