export interface TrustedWifiDevice {
  deviceId: string;
  advertisedName: string;
  alias: string;
  /** Last known `host:port`; treated as a hint, never as the only way back. */
  endpoint: string;
  productNumber: string | null;
  profileId: number | null;
  lastConnectedAt: string;
  pairingPin?: string;
}

const ENCRYPTED_STORAGE_KEY = "tsyd-smartlink-trusted-wifi-devices-v1-encrypted";
const MAX_RECORDS = 20;
let mutationQueue: Promise<void> = Promise.resolve();

export async function loadTrustedWifiDevices(): Promise<TrustedWifiDevice[]> {
  try {
    const result = await wx.getStorage<unknown>({
      key: ENCRYPTED_STORAGE_KEY,
      encrypt: true,
    });
    if (!Array.isArray(result.data)) throw new Error("加密凭据格式无效");
    return coalesceTrustedWifiDevices(result.data.map(validateRecord));
  } catch (error) {
    if (isMissingStorageKey(error)) return [];
    throw new Error(`无法读取已配网设备凭据：${errorMessage(error)}`);
  }
}

export async function upsertTrustedWifiDevice(
  record: TrustedWifiDevice & { pairingPin: string },
): Promise<void> {
  validatePairingPin(record.pairingPin);
  await runMutation(async () => {
    const records = (await loadTrustedWifiDevices()).filter(
      (item) => !sameIdentity(item, record),
    );
    await save([record, ...records].slice(0, MAX_RECORDS));
  });
}

/** Records a new address for a device that moved to a different lease. */
export async function rememberTrustedWifiEndpoint(
  deviceId: string,
  endpoint: string,
): Promise<void> {
  await runMutation(async () => {
    const records = await loadTrustedWifiDevices();
    const target = records.find((record) => record.deviceId === deviceId);
    if (!target || target.endpoint === endpoint) return;
    await save(
      records.map((record) =>
        record.deviceId === deviceId
          ? { ...record, endpoint, lastConnectedAt: new Date().toISOString() }
          : record,
      ),
    );
  });
}

export async function deleteTrustedWifiPairingPin(deviceId: string): Promise<void> {
  await runMutation(async () => {
    const records = await loadTrustedWifiDevices();
    const target = records.find((record) => record.deviceId === deviceId);
    if (!target?.pairingPin) return;
    await save(
      records.map((record) =>
        record.deviceId === deviceId ? { ...record, pairingPin: undefined } : record,
      ),
    );
  });
}

export async function deleteTrustedWifiDevice(deviceId: string): Promise<void> {
  await runMutation(async () => {
    const records = await loadTrustedWifiDevices();
    const next = records.filter((record) => record.deviceId !== deviceId);
    if (next.length === records.length) return;
    await save(next);
  });
}

async function save(records: TrustedWifiDevice[]): Promise<void> {
  try {
    await wx.setStorage({ key: ENCRYPTED_STORAGE_KEY, data: records, encrypt: true });
  } catch (error) {
    throw new Error(`无法保存已配网设备凭据：${errorMessage(error)}`);
  }
}

function runMutation(operation: () => Promise<void>): Promise<void> {
  const next = mutationQueue.then(operation, operation);
  mutationQueue = next.catch(() => undefined);
  return next;
}

function validateRecord(value: unknown): TrustedWifiDevice {
  if (!isObject(value)) throw new Error("已配网设备记录格式无效");
  const record: TrustedWifiDevice = {
    deviceId: stringField(value, "deviceId"),
    advertisedName: stringField(value, "advertisedName"),
    alias: stringField(value, "alias"),
    endpoint: stringField(value, "endpoint"),
    productNumber: typeof value.productNumber === "string" ? value.productNumber : null,
    profileId: optionalProfileId(value.profileId),
    lastConnectedAt: stringField(value, "lastConnectedAt"),
  };
  if (!/^[^:]+:\d{1,5}$/.test(record.endpoint)) throw new Error("已配网设备地址无效");
  if (value.pairingPin !== undefined) {
    if (typeof value.pairingPin !== "string") throw new Error("加密配对码格式无效");
    validatePairingPin(value.pairingPin);
    record.pairingPin = value.pairingPin;
  }
  return record;
}

export function coalesceTrustedWifiDevices(
  devices: readonly TrustedWifiDevice[],
): TrustedWifiDevice[] {
  const result: TrustedWifiDevice[] = [];
  for (const candidate of devices) {
    const index = result.findIndex((device) => sameIdentity(device, candidate));
    if (index < 0) {
      result.push(candidate);
      continue;
    }
    const current = result[index];
    const newest = candidate.lastConnectedAt > current.lastConnectedAt
      ? candidate
      : current;
    const older = newest === candidate ? current : candidate;
    const preferredPresentation = presentationScore(candidate) > presentationScore(current)
      ? candidate
      : current;
    result[index] = {
      ...newest,
      advertisedName: preferredPresentation.advertisedName,
      alias: preferredPresentation.alias,
      profileId: preferredPresentation.profileId ?? newest.profileId,
      pairingPin: newest.pairingPin ?? older.pairingPin,
    };
  }
  return result;
}

function sameIdentity(left: TrustedWifiDevice, right: TrustedWifiDevice): boolean {
  const leftProductNumber = left.productNumber?.trim() || null;
  const rightProductNumber = right.productNumber?.trim() || null;
  if (leftProductNumber || rightProductNumber) {
    return leftProductNumber !== null && leftProductNumber === rightProductNumber;
  }
  return left.endpoint === right.endpoint;
}

function presentationScore(device: TrustedWifiDevice): number {
  return (endpointLike(device.advertisedName) ? 0 : 2) +
    (endpointLike(device.alias) ? 0 : 1) +
    (device.profileId === null ? 0 : 1);
}

function endpointLike(value: string): boolean {
  return /^\[?[0-9a-f:.]+\]?:\d{1,5}$/i.test(value.trim());
}

function optionalProfileId(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  if (!Number.isInteger(value) || (value as number) < 0 || (value as number) > 0xffff) {
    throw new Error("已配网设备 Profile 无效");
  }
  return value as number;
}

function validatePairingPin(pin: string): void {
  if (!/^[0-9]{6}$/.test(pin)) throw new Error("加密配对码必须为 6 位数字");
}

function stringField(value: Record<string, unknown>, key: string): string {
  const field = value[key];
  if (typeof field !== "string" || field.length === 0) {
    throw new Error(`已配网设备字段 ${key} 无效`);
  }
  return field;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isMissingStorageKey(error: unknown): boolean {
  return errorMessage(error).toLowerCase().includes("data not found");
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (isObject(error) && typeof error.errMsg === "string") return error.errMsg;
  return String(error);
}
