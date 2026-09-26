import DeviceHistoryView from "./DeviceHistoryView";
import DeviceWorkspaceHeader from "./DeviceWorkspaceHeader";
import { deviceRegistry, type DeviceSession } from "$lib/device-kernel";
import { useI18n } from "$lib/i18n-react";
import AppIcon from "./AppIcon";

type Props = {
  session: DeviceSession | null;
  onOpenDevices: () => void;
  onDisconnect: (sessionId: string) => void;
  disconnecting: boolean;
  disconnectError: string;
};

export default function DeviceWorkspace({
  session,
  onOpenDevices,
  onDisconnect,
  disconnecting,
  disconnectError,
}: Props) {
  const { t, locale } = useI18n();

  if (!session) {
    return (
      <section className="liquid-surface grid min-h-[28rem] place-items-center rounded-[1.25rem] border border-dashed border-base-300 p-6 text-center">
        <div className="max-w-md">
          <span className="mx-auto grid size-14 place-items-center rounded-2xl bg-primary/10 text-primary">
            <AppIcon name="devices" className="size-7" />
          </span>
          <h1 className="m-0 mt-4 text-xl font-extrabold">{t("device.noActiveTitle")}</h1>
          <button className="btn btn-primary mt-5 font-semibold" type="button" onClick={onOpenDevices}>
            {t("device.openDevices")}
          </button>
        </div>
      </section>
    );
  }

  const module = deviceRegistry.byId(session.moduleId);
  if (!module) {
    return (
      <section className="liquid-surface grid min-h-[28rem] place-items-center rounded-[1.25rem] border border-base-300 p-6 text-center">
        <div className="max-w-lg">
          <span className="badge badge-warning badge-soft font-semibold">
            Profile {session.profile.profileId}
          </span>
          <h1 className="m-0 mt-4 text-xl font-extrabold">{t("device.moduleMissingTitle")}</h1>
        </div>
      </section>
    );
  }

  if (session.profile.transport === "serial") {
    return (
      <div className="grid gap-3">
        {disconnectError && (
          <div className="alert alert-error text-sm font-semibold" role="alert">
            {disconnectError}
          </div>
        )}
        <div className="liquid-device-workspace grid gap-4 sm:gap-5">
          <DeviceWorkspaceHeader
            alias={session.profile.alias}
            modelName={module.displayName(session.profile, locale)}
            disconnecting={disconnecting}
            onDisconnect={() => onDisconnect(session.profile.sessionId)}
          />
          <DeviceHistoryView profile={session.profile} active connected={session.connectionState === "connected"} />
        </div>
      </div>
    );
  }

  const View = module.View;
  return (
    <div className="grid gap-3">
      {disconnectError && (
        <div className="alert alert-error text-sm font-semibold" role="alert">
          {disconnectError}
        </div>
      )}
      <View
        profile={session.profile}
        connectionState={session.connectionState}
        state={session.moduleState}
        onDisconnect={() => onDisconnect(session.profile.sessionId)}
        disconnecting={disconnecting}
        key={session.profile.sessionId}
      />
    </div>
  );
}
