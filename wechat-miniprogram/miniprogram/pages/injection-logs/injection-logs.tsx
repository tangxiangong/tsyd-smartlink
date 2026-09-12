import { useMemo } from "react";
import Taro from "@tarojs/taro";
import LogsPage from "../logs/logs";
import { createInjectionPreviewSession } from "../../services/injection-preview";
export default function InjectionLogsPage() {
  const isPreview = Taro.getCurrentInstance().router?.params.injectionPreview === "1";
  const previewSession = useMemo(() => isPreview ? createInjectionPreviewSession() : undefined, [isPreview]);
  return <LogsPage requiredProfileId={3} previewSession={previewSession} />;
}
