export interface SoftApIdentity {
  productSuffix: string;
  ssid: string;
  password: string;
  displayName: string;
}

const SETUP_SUFFIX = "-SETUP";
const PRODUCT_PREFIX = "TS-";
const SSID_MAX_LENGTH = 32;
const PRODUCT_SUFFIX_LENGTH = 8;
const UNNUMBERED_PIN = "123456";

/**
 * Derives the setup hotspot credentials the device advertises for its own
 * product number, mirroring the desktop `SoftApIdentity::from_ssid`.
 */
export function parseSoftApIdentity(rawSsid: string): SoftApIdentity | null {
  const ssid = rawSsid.trim();
  if (ssid.length > SSID_MAX_LENGTH || !ssid.endsWith(SETUP_SUFFIX)) return null;
  const identity = ssid.slice(0, ssid.length - SETUP_SUFFIX.length);
  if (
    !identity.startsWith(PRODUCT_PREFIX) ||
    identity.length <= PRODUCT_PREFIX.length ||
    !/^[0-9A-Za-z-]+$/.test(identity)
  ) {
    return null;
  }

  const tail = identity.slice(identity.length - PRODUCT_SUFFIX_LENGTH);
  const numbered =
    identity.length > PRODUCT_PREFIX.length + PRODUCT_SUFFIX_LENGTH && /^\d{8}$/.test(tail);
  const productModel = numbered
    ? identity.slice(0, identity.length - PRODUCT_SUFFIX_LENGTH)
    : identity;
  const productSuffix = numbered ? tail : "";
  if (productModel.length <= PRODUCT_PREFIX.length) return null;

  const pin = productSuffix === "" ? UNNUMBERED_PIN : productSuffix.slice(2);
  return {
    productSuffix,
    ssid,
    password: `TSYD${pin}`,
    displayName: identity,
  };
}

export function parseSoftApProductSuffix(ssid: string): string | null {
  return parseSoftApIdentity(ssid)?.productSuffix ?? null;
}
