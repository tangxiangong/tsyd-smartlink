import { useEffect, useState } from "react";
import { serialPorts, type SerialConnectInput } from "$lib/serial-client";
import { useI18n } from "$lib/i18n-react";
import { fieldLabel, fieldLabelText, inputBase, selectBase } from "$lib/ui";
export default function SerialConnectionForm({
  busy,
  onConnect,
}: {
  busy: boolean;
  onConnect: (input: SerialConnectInput) => Promise<boolean>;
}) {
  const { t } = useI18n();
  const [ports, setPorts] = useState<string[]>([]),
    [portName, setPort] = useState("");
  const [profileId, setProfile] = useState(2),
    [pairingPin, setPin] = useState("");
  const [loading, setLoading] = useState(false),
    [error, setError] = useState("");
  async function refresh() {
    setLoading(true);
    setError("");
    try {
      const found = await serialPorts();
      setPorts(found);
      setPort((old) => (found.includes(old) ? old : (found[0] ?? "")));
    } catch (error) {
      setError(String(error));
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    void refresh();
  }, []);
  return (
    <form
      className="grid gap-4 p-5"
      onSubmit={(event) => {
        event.preventDefault();
        void onConnect({ portName, profileId, pairingPin }).then((ok) => {
          if (ok) setPin("");
        });
      }}
    >
      <div className="grid grid-cols-[minmax(0,1.2fr)_minmax(7rem,0.7fr)_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5">
        <label className={fieldLabelText} htmlFor="serial-port">
          {t("serial.port")}
        </label>
        <label className={fieldLabelText} htmlFor="serial-device-type">
          {t("serial.deviceType")}
        </label>
        <label className={fieldLabelText} htmlFor="serial-password">
          {t("serial.password")}
        </label>
        <span aria-hidden="true" />
        <select
          id="serial-port"
          className="liquid-date-trigger serial-select-arrow select select-bordered w-full min-w-0"
          value={portName}
          onPointerDown={() => void refresh()}
          onChange={(e) => setPort(e.target.value)}
          disabled={busy}
          required
        >
          {!ports.length && <option value="">{t("serial.noPorts")}</option>}
          {ports.map((port) => (
            <option key={port} value={port}>
              {port.replace(/^\/dev\/cu\./, "")}
            </option>
          ))}
        </select>
        <select
          id="serial-device-type"
          className="liquid-date-trigger serial-select-arrow select select-bordered w-full min-w-0"
          value={profileId}
          onChange={(e) => setProfile(Number(e.target.value))}
          disabled={busy}
        >
          <option value={2}>{t("serial.infusion")}</option>
          <option value={3}>{t("serial.injection")}</option>
        </select>
        <input
          id="serial-password"
          className={`liquid-filter-input ${inputBase} min-w-0`}
          type="password"
          inputMode="numeric"
          autoComplete="off"
          value={pairingPin}
          onChange={(e) => setPin(e.target.value)}
          disabled={busy}
        />
        <button
          className="btn btn-primary btn-sm serial-connect-button"
          disabled={busy || loading || !portName}
        >
          {busy ? <span className="loading loading-spinner loading-sm" /> : null}
          {t("serial.connect")}
        </button>
      </div>
      {error && (
        <div role="alert" className="alert alert-error">
          {error}
        </div>
      )}
    </form>
  );
}
