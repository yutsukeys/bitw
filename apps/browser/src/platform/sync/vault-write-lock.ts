// The manager and background have separate state providers. Hold the same extension-wide
// lock from the server request through the local write so an older response cannot land last.
export async function withVaultWriteLock<T>(work: () => Promise<T>): Promise<T> {
  return await navigator.locks.request("vault-write", work);
}
