import LogsPage from "../logs/logs";
import "./infusion-logs.css";

/**
 * 输液泵与 MCC 共用设备端日志分页、存储统计和分片导出实现。
 * `requiredProfileId` 只约束当前页面选择 Profile 2 会话，不复制任何本地数组分页逻辑。
 */
export default function InfusionLogsPage() {
  return <LogsPage requiredProfileId={2} />;
}
