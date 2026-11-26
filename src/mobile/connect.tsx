import { Scroll, cleanup, effect, keyboardFrame, safeArea } from "nsh";
import { NavPage } from "nsh/base";
import { createConnectionFlow, type ConnectionFlowModel, type ConnectionFlowProps } from "../connection";
import { mobileStatusBar, pageHeader } from "./settings";

/**
 * 手机“添加设备”页：压入导航栈，使用系统标题栏与返回手势；配网进行中禁止返回。
 * 需要配对时由外壳压入配对页（`onPairingChange`），两页共用同一份配对状态。
 */
export function MobileAddPage(props: ConnectionFlowProps & {
  onFlow: (flow: ConnectionFlowModel | null) => void;
  onPairingChange: (open: boolean) => void;
}) {
  const flow = createConnectionFlow(props);
  props.onFlow(flow);
  cleanup(() => props.onFlow(null));
  let shown = false;
  effect(() => {
    const open = flow.pending() !== null && !flow.recovering();
    if (open === shown) return;
    shown = open;
    props.onPairingChange(open);
  });
  const locked = () => flow.wifiOwnsWork();
  return <NavPage title={flow.t("overview.addDevice")} class="flex-1 bg-background" headerClass={pageHeader}
    statusBar={mobileStatusBar()} popOnBack={!locked()} popOnSwipe={!locked()}>
    <Scroll class="flex-1" contentClass="gap-5 px-4 pt-3" contentStyle={{ paddingBottom: safeArea().bottom + 24 }}>
      <flow.Kinds />
      <flow.Status />
      <flow.Picker />
    </Scroll>
  </NavPage>;
}

/** 手机配对页：表单随键盘让出空间，返回即取消本次配对。 */
export function MobilePairPage(props: { flow: ConnectionFlowModel }) {
  const flow = props.flow;
  const locked = () => flow.wifiOwnsWork();
  return <NavPage title={flow.pairingTitle()} class="flex-1 bg-background" headerClass={pageHeader}
    statusBar={mobileStatusBar()} popOnBack={!locked()} popOnSwipe={!locked()} onDismiss={flow.closePairing}>
    <Scroll class="flex-1" contentClass="px-4 pt-4" keyboardDismissMode="interactive"
      contentStyle={{ paddingBottom: Math.max(safeArea().bottom, keyboardFrame().height) + 24 }}>
      <If when={flow.pending()}>{target => <flow.PairPage target={target} />}</If>
    </Scroll>
  </NavPage>;
}
