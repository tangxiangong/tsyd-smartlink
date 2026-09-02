/**
 * Starts the response timeout only when the transport actually starts writing.
 * A write failure always clears/rejects the pending response before returning.
 */
export async function requestAfterWriteStarts<T>(
  write: (onStart: () => void) => Promise<void>,
  waitForResponse: () => Promise<T>,
  clearPending: (error: unknown) => void,
): Promise<T> {
  const state: { response?: Promise<T> } = {};
  try {
    await write(() => {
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
