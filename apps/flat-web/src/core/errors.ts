import type { CoreErrorName } from "./types";

/** An error the UI can explain; `name` is one of the `CoreErrorName` values. */
export class CoreError extends Error {
  constructor(
    readonly name: CoreErrorName,
    message?: string,
  ) {
    super(message ?? name);
  }
}

export function isCoreError(error: unknown, name?: CoreErrorName): error is CoreError {
  return error instanceof CoreError && (name == null || error.name === name);
}

/**
 * Turns an error from fetch or from the SDK's own HTTP calls into a CoreError. The SDK reports
 * network failures and server answers as plain errors or strings, so this reads their text.
 */
export function toCoreError(error: unknown): CoreError {
  if (error instanceof CoreError) {
    return error;
  }
  const text = describe(error);
  if (
    (typeof navigator !== "undefined" && navigator.onLine === false) ||
    error instanceof TypeError ||
    /failed to fetch|networkerror|load failed|error sending request|network connection/i.test(text)
  ) {
    return new CoreError("Offline", "No connection to the server");
  }
  if (/\b401\b|unauthori[sz]ed/i.test(text)) {
    return new CoreError("SessionExpired", "The session has expired. Log in again.");
  }
  // SDK exceptions can contain the input that failed validation.
  return new CoreError("ServerError", "The vault request could not be completed");
}

function describe(error: unknown): string {
  if (typeof error === "string") {
    return error;
  }
  if (error instanceof Error) {
    return error.message;
  }
  return "";
}
