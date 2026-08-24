const REPLACEMENT_CODE_POINT = 0xfffd;

/** UTF-8 codec that does not depend on Web APIs absent from some WeChat JSCore versions. */
export function encodeUtf8(value: string): Uint8Array {
  const bytes: number[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const first = value.charCodeAt(index);
    let codePoint = first;

    if (first >= 0xd800 && first <= 0xdbff) {
      const second = value.charCodeAt(index + 1);
      if (second >= 0xdc00 && second <= 0xdfff) {
        codePoint = 0x10000 + ((first - 0xd800) << 10) + (second - 0xdc00);
        index += 1;
      } else {
        codePoint = REPLACEMENT_CODE_POINT;
      }
    } else if (first >= 0xdc00 && first <= 0xdfff) {
      codePoint = REPLACEMENT_CODE_POINT;
    }

    if (codePoint <= 0x7f) {
      bytes.push(codePoint);
    } else if (codePoint <= 0x7ff) {
      bytes.push(0xc0 | (codePoint >> 6), 0x80 | (codePoint & 0x3f));
    } else if (codePoint <= 0xffff) {
      bytes.push(
        0xe0 | (codePoint >> 12),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f),
      );
    } else {
      bytes.push(
        0xf0 | (codePoint >> 18),
        0x80 | ((codePoint >> 12) & 0x3f),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f),
      );
    }
  }
  return Uint8Array.from(bytes);
}

export function decodeUtf8(bytes: Uint8Array): string {
  let value = "";
  for (let index = 0; index < bytes.length;) {
    const first = bytes[index];
    let codePoint = REPLACEMENT_CODE_POINT;
    let width = 1;

    if (first <= 0x7f) {
      codePoint = first;
    } else if (first >= 0xc2 && first <= 0xdf && isContinuation(bytes[index + 1])) {
      codePoint = ((first & 0x1f) << 6) | (bytes[index + 1] & 0x3f);
      width = 2;
    } else if (
      first >= 0xe0
      && first <= 0xef
      && isValidThreeByteSecond(first, bytes[index + 1])
      && isContinuation(bytes[index + 2])
    ) {
      codePoint = ((first & 0x0f) << 12)
        | ((bytes[index + 1] & 0x3f) << 6)
        | (bytes[index + 2] & 0x3f);
      width = 3;
    } else if (
      first >= 0xf0
      && first <= 0xf4
      && isValidFourByteSecond(first, bytes[index + 1])
      && isContinuation(bytes[index + 2])
      && isContinuation(bytes[index + 3])
    ) {
      codePoint = ((first & 0x07) << 18)
        | ((bytes[index + 1] & 0x3f) << 12)
        | ((bytes[index + 2] & 0x3f) << 6)
        | (bytes[index + 3] & 0x3f);
      width = 4;
    }

    value += codePoint <= 0xffff
      ? String.fromCharCode(codePoint)
      : String.fromCharCode(
        0xd800 + ((codePoint - 0x10000) >> 10),
        0xdc00 + ((codePoint - 0x10000) & 0x3ff),
      );
    index += width;
  }
  return value;
}

function isContinuation(value: number | undefined): value is number {
  return value !== undefined && value >= 0x80 && value <= 0xbf;
}

function isValidThreeByteSecond(first: number, second: number | undefined): boolean {
  if (!isContinuation(second)) return false;
  if (first === 0xe0) return second >= 0xa0;
  if (first === 0xed) return second <= 0x9f;
  return true;
}

function isValidFourByteSecond(first: number, second: number | undefined): boolean {
  if (!isContinuation(second)) return false;
  if (first === 0xf0) return second >= 0x90;
  if (first === 0xf4) return second <= 0x8f;
  return true;
}
