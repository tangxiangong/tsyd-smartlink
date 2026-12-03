/** The request was written, but no matching response arrived before its deadline. */
export class ResponseTimeoutError extends Error {}

/**
 * Checks whether writing can start and exposes cancellation for the response wait.
 * @param cancel Rejects the pending response with the supplied error.
 * @throws If the request was canceled before writing started.
 */
export type BeforeRequestWrite = (cancel: (error: Error) => void) => void;

/**
 * Starts the response timeout only when the transport actually starts writing.
 * @param write Calls its callback when writing can start and finishes writing all bytes.
 * @param waitForResponse Registers the matching response and its deadline.
 * @param clearPending Rejects and removes the matched response on cancellation or write failure.
 * @param beforeWrite Optional guard and cancellation binding.
 * @returns The matching response or a rejected promise after the write has settled.
 */
export async function requestAfterWriteStarts<T>(
  write: (onStart: () => void) => Promise<void>,
  waitForResponse: () => Promise<T>,
  clearPending: (error: unknown) => void,
  beforeWrite?: BeforeRequestWrite,
): Promise<T> {
  const state: { response?: Promise<T> } = {};
  try {
    await write(() => {
      beforeWrite?.(clearPending);
      state.response = waitForResponse();
      void state.response.catch(() => undefined);
    });
    if (!state.response) throw new Error("请求未开始写入");
    return await state.response;
  } catch (error) {
    clearPending(error);
    if (state.response) await state.response.catch(() => undefined);
    throw error;
  }
}
