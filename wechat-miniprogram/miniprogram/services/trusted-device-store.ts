export interface TrustedDeviceCredential {
  peripheralId: string;
  advertisedName: string;
  alias: string;
  lastConnectedAt: string;
  pairingPin?: string;
}

const ENCRYPTED_STORAGE_KEY = "tsyd-smartlink-trusted-devices-v2-encrypted";
let mutationQueue: Promise<void> = Promise.resolve();

export async function loadTrustedDeviceCredentials(): Promise<TrustedDeviceCredential[]> {
  try {
    const result = await wx.getStorage<unknown>({
      key: ENCRYPTED_STORAGE_KEY,
      encrypt: true,
    });
    if (!Array.isArray(result.data)) throw new Error("加密凭据格式无效");
    return result.data.map(validateRecord);
  } catch (error) {
    if (isMissingStorageKey(error)) return [];
    throw new Error(`无法读取加密设备凭据：${errorMessage(error)}`);
  }
}

export async function loadTrustedDevicePairingPin(peripheralId: string): Promise<string | null> {
  const records = await loadTrustedDeviceCredentials();
  return records.find((record) => record.peripheralId === peripheralId)?.pairingPin ?? null;
}

export async function upsertTrustedDeviceCredential(
  record: TrustedDeviceCredential & { pairingPin: string },
): Promise<void> {
  validatePairingPin(record.pairingPin);
  await runMutation(async () => {
    const records = (await loadTrustedDeviceCredentials())
      .filter((item) => item.peripheralId !== record.peripheralId);
    await saveTrustedDeviceCredentials([record, ...records].slice(0, 20));
  });
}

export async function deleteTrustedDevicePairingPin(peripheralId: string): Promise<void> {
  await runMutation(async () => {
    const records = await loadTrustedDeviceCredentials();
    const target = records.find((record) => record.peripheralId === peripheralId);
    if (!target?.pairingPin) return;
    const next = records.map((record) =>
      record.peripheralId === peripheralId
        ? { ...record, pairingPin: undefined }
        : record,
    );
    await saveTrustedDeviceCredentials(next);
  });
}

export async function deleteTrustedDeviceCredential(peripheralId: string): Promise<void> {
  await runMutation(async () => {
    const records = await loadTrustedDeviceCredentials();
    const next = records.filter((record) => record.peripheralId !== peripheralId);
    if (next.length === records.length) return;
    await saveTrustedDeviceCredentials(next);
  });
}

async function saveTrustedDeviceCredentials(records: TrustedDeviceCredential[]): Promise<void> {
  try {
    await wx.setStorage({
      key: ENCRYPTED_STORAGE_KEY,
      data: records,
      encrypt: true,
    });
  } catch (error) {
    throw new Error(`无法保存加密设备凭据：${errorMessage(error)}`);
  }
}

function runMutation(operation: () => Promise<void>): Promise<void> {
  const next = mutationQueue.then(operation, operation);
  mutationQueue = next.catch(() => undefined);
  return next;
}

function validateRecord(value: unknown): TrustedDeviceCredential {
  if (!isObject(value)) throw new Error("加密凭据记录格式无效");
  const peripheralId = stringField(value, "peripheralId");
  const advertisedName = stringField(value, "advertisedName");
  const alias = stringField(value, "alias");
  const lastConnectedAt = stringField(value, "lastConnectedAt");
  const pairingPin = value.pairingPin;
  if (pairingPin !== undefined) {
    if (typeof pairingPin !== "string") throw new Error("加密配对码格式无效");
    validatePairingPin(pairingPin);
  }
  return { peripheralId, advertisedName, alias, lastConnectedAt, pairingPin };
}

function validatePairingPin(pin: string): void {
  if (!/^[0-9]{6}$/.test(pin)) throw new Error("加密配对码必须为 6 位数字");
}

function stringField(
  value: Record<string, unknown>,
  key: keyof TrustedDeviceCredential,
): string {
  const field = value[key];
  if (typeof field !== "string" || field.length === 0) {
    throw new Error(`加密凭据字段 ${key} 无效`);
  }
  return field;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isMissingStorageKey(error: unknown): boolean {
  const message = errorMessage(error).toLowerCase();
  return message.includes("data not found");
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (isObject(error) && typeof error.errMsg === "string") return error.errMsg;
  return String(error);
}
