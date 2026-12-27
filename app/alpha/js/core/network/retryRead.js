/**
 * Asks again when a download fails: a phone on mobile data often drops the
 * first request, and Home would stay wrong until the next sync.
 */
export async function retryRead(read, waits = [800, 2500]) {
  for (const wait of waits) {
    try {
      return await read();
    } catch {
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
  return read();
}
