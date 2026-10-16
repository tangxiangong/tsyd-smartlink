import { useEffect, useState } from "react";
import { Text, View } from "@tarojs/components";
import { Button } from "../app-button/app-button";
import { AppIcon } from "../app-icon/app-icon";
import { getUsageTime } from "../../services/device-controller";
import type { DeviceProfile, UsageTimeDetails } from "../../services/types";
import { formatUsageDay, formatUsageDuration } from "../../services/usage-time";
import "./usage-time-panel.css";

export function UsageTimePanel({ profile, active }: { profile: DeviceProfile; active: boolean }) {
  const [details, setDetails] = useState<UsageTimeDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    if (!active) return;
    let current = true;
    setLoading(true);
    setFailed(false);
    setDetails(null);
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let attempts = 0;
    const load = () => {
      attempts++;
      void getUsageTime({ transport: profile.transport, address: profile.address })
        .then(value => {
          if (!current) return;
          // Storage can still be initializing just after the device connects.
          if (value.status === "loading" && attempts < 5) {
            retryTimer = setTimeout(load, 1_000);
            return;
          }
          setDetails(value.status === "loading" ? null : value);
          setFailed(value.status === "loading");
          setLoading(false);
        }).catch(() => {
          if (!current) return;
          setFailed(true);
          setLoading(false);
        });
    };
    load();
    return () => { current = false; clearTimeout(retryTimer); };
  }, [active, profile.sessionId, profile.transport, profile.address, refresh]);
  const warning = failed || details?.status === "storageError";
  const status = loading || details?.status === "loading" ? "正在读取使用时长…"
    : failed || !details ? "使用时长读取失败，请重试。"
    : details.status === "storageError"
      ? details.totalSeconds === null ? "统计读取失败，请重试。" : "保存失败，当前统计尚未落盘。"
      : "统计正常";
  return (
    <View className="usage-time-panel" aria-label="使用时长">
      <View className="usage-time-header">
        <View><Text className="usage-time-title">使用时长</Text><Text className="usage-time-description">仅统计治疗运行时间，按设备日期统计</Text></View>
        <Button className="usage-time-refresh" disabled={loading} aria-label="刷新使用时长" onClick={() => setRefresh(value => value + 1)}>
          {loading ? <View className="button-spinner" /> : <AppIcon name="refresh" />}
        </Button>
      </View>
      <View className={`usage-time-status ${warning ? "is-warning" : ""}`} role={warning ? "alert" : "status"}>{status}</View>
      <View className="usage-time-totals">
        <View className="usage-time-total-item"><Text className="usage-time-label">今日使用</Text><Text className="usage-time-total">{formatUsageDuration(details?.daySeconds[6])}</Text></View>
        <View className="usage-time-total-item"><Text className="usage-time-label">累计使用</Text><Text className="usage-time-total">{formatUsageDuration(details?.totalSeconds)}</Text></View>
      </View>
      <View className="usage-time-days">
        <Text className="usage-time-label">近七日</Text>
        {Array.from({ length: 7 }, (_, i) => <View className="usage-time-day" key={i}>
          <Text>{details ? formatUsageDay(details.firstDay + i) : "--"}</Text>
          <Text className="usage-time-duration">{formatUsageDuration(details?.daySeconds[i])}</Text>
        </View>)}
      </View>
    </View>
  );
}
