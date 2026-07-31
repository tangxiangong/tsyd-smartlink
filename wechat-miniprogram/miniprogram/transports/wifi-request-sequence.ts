export const WIFI_REQUEST_SEQ_MIN = 0x01;
export const WIFI_REQUEST_SEQ_MAX = 0x7f;

export function takeWifiRequestSequence(next: number) {
  const seq = Math.min(
    WIFI_REQUEST_SEQ_MAX,
    Math.max(WIFI_REQUEST_SEQ_MIN, next),
  );
  return {
    seq,
    next: seq === WIFI_REQUEST_SEQ_MAX ? WIFI_REQUEST_SEQ_MIN : seq + 1,
  };
}
