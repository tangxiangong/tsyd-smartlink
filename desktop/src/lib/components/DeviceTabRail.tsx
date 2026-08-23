import type { DeviceSession } from "$lib/device-kernel";
import { identifyDevice } from "$lib/device-identification";
import { useI18n } from "$lib/i18n-react";
import type { PageKey } from "$lib/types";
import AppIcon from "./AppIcon";
import DeviceTypeIcon from "./DeviceTypeIcon";

type Props = {
  sessions: DeviceSession[];
  activePage: PageKey;
  activeSessionId: string | null;
  onOpenHome: () => void;
  onSelectSession: (sessionId: string) => void;
};

export default function DeviceTabRail({ sessions, activePage, activeSessionId, onOpenHome, onSelectSession }: Props) {
  const { locale, t } = useI18n();

  return (
    <aside className="hidden w-[4.5rem] shrink-0 border-r border-base-300 bg-base-100 px-2 py-3 sm:flex sm:flex-col" aria-label={t("device.switcher")}>
      <button
        className={`relative grid aspect-square w-full place-items-center rounded-xl transition-colors ${activePage === "overview" ? "bg-primary text-primary-content shadow-sm" : "text-base-content/55 hover:bg-base-200 hover:text-base-content"}`}
        type="button"
        title={t("nav.connectShort")}
        aria-label={t("nav.connectShort")}
        aria-current={activePage === "overview" ? "page" : undefined}
        onClick={onOpenHome}
      >
        <AppIcon name="devices" className="size-5" />
      </button>

      <div className="my-3 h-px bg-base-300" />

      <div className="grid min-h-0 flex-1 auto-rows-max gap-2 overflow-y-auto">
        {sessions.map((session, index) => {
          const presentation = identifyDevice(
            session.profile.advertisedName,
            locale,
            session.profile.profileId,
          );
          const selected = activePage === "device" && session.profile.sessionId === activeSessionId;
          const fault = session.summary.runState === "fault";
          const online = session.connectionState === "connected";
          return (
            <button
              key={session.profile.sessionId}
              className={`relative grid aspect-square w-full place-items-center rounded-xl border transition-colors ${selected ? "border-primary/30 bg-primary/12 text-primary" : "border-transparent text-base-content/50 hover:border-base-300 hover:bg-base-200 hover:text-base-content"}`}
              type="button"
              title={session.profile.alias}
              aria-label={session.profile.alias}
              aria-current={selected ? "page" : undefined}
              onClick={() => onSelectSession(session.profile.sessionId)}
            >
              <DeviceTypeIcon type={presentation.type} className="size-5" />
              <span className="absolute left-1.5 top-1.5 text-[0.58rem] font-black tabular-nums opacity-60">{index + 1}</span>
              <span className={`absolute bottom-1.5 right-1.5 size-2 rounded-full ring-2 ring-base-100 ${fault ? "bg-error" : online ? "bg-success" : "bg-base-content/25"}`} />
            </button>
          );
        })}
      </div>
    </aside>
  );
}
