import { CoreError } from "./errors";
import type { ServerId } from "./types";
import { decodeAccessToken, prop } from "./util";

// What the server sees: the web vault on Safari (DeviceType.SafariBrowser), at the fork's version.
// A current version matters: servers hide newer item types from old clients.
export const CLIENT_NAME = "web";
export const CLIENT_VERSION = "2026.11.1";
export const DEVICE_TYPE = 17;
export const SDK_DEVICE_TYPE = "SafariBrowser";
export const DEVICE_NAME = "safari";
export const CLIENT_ID = "web";

// Refresh this long before the access token expires, as the other clients do.
const REFRESH_MARGIN_SECONDS = 5 * 60;

export interface ServerUrls {
  base: string;
  api: string;
  identity: string;
  icons: string;
}

/** Each server is reached through this site's own proxy at /us, /eu or /vw. */
export function serverUrls(server: ServerId): ServerUrls {
  if (!["us", "eu", "vw"].includes(server)) {
    throw new CoreError("ServerError", "Unknown server");
  }
  const base = new URL(`/${server}`, location.origin).href;
  return { base, api: `${base}/api`, identity: `${base}/identity`, icons: `${base}/icons` };
}

export interface Tokens {
  accessToken: string | null;
  refreshToken: string | null;
}

export interface JsonResponse {
  status: number;
  body: unknown;
}

export class ServerApi {
  readonly urls: ServerUrls;
  tokens: Tokens | null = null;
  /** Persists new tokens after a refresh. */
  onTokens: ((tokens: Tokens) => Promise<void>) | null = null;
  /** The server refused the refresh token: the session is over. */
  onSessionExpired: (() => Promise<void>) | null = null;
  private refreshing: Promise<string> | null = null;

  constructor(
    readonly server: ServerId,
    readonly deviceId: string,
  ) {
    this.urls = serverUrls(server);
  }

  /** POST {identity}/connect/token with a form body; returns any JSON answer, error or not. */
  async postToken(form: Record<string, string>): Promise<JsonResponse> {
    const body = Object.entries(form)
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
      .join("&");
    const headers = this.baseHeaders();
    headers.set("Content-Type", "application/x-www-form-urlencoded; charset=utf-8");
    return this.fetchJson(`${this.urls.identity}/connect/token`, {
      method: "POST",
      headers,
      body,
      cache: "no-store",
    });
  }

  /** Unauthenticated JSON request to identity (prelogin). */
  async identity(path: string, body: unknown): Promise<JsonResponse> {
    return this.fetchJson(`${this.urls.identity}${path}`, this.jsonInit("POST", body, null));
  }

  /** JSON request to the API. Authenticated unless `auth` is false. Throws CoreError on failure. */
  async api(method: string, path: string, body?: unknown, auth = true): Promise<unknown> {
    const url = `${this.urls.api}${path}`;
    let token = auth ? await this.accessToken() : null;
    let res = await this.fetchJson(url, this.jsonInit(method, body, token));
    if (res.status === 401 && auth) {
      token = await this.refresh();
      res = await this.fetchJson(url, this.jsonInit(method, body, token));
      if (res.status === 401) {
        throw new CoreError("SessionExpired", "The session has expired. Log in again.");
      }
    }
    if (res.status < 200 || res.status >= 300) {
      throw new CoreError("ServerError", errorMessage(res.body, res.status));
    }
    return res.body;
  }

  /** A valid access token, refreshed when it is about to expire. Used by the SDK for its calls too. */
  async accessToken(): Promise<string> {
    const tokens = this.tokens;
    if (tokens == null) {
      throw new CoreError("SessionExpired", "Not logged in");
    }
    // Only refresh tokens persist. Unlocking and reading a saved vault need no connection.
    if (tokens.accessToken == null) {
      return this.refresh();
    }
    const { exp } = decodeAccessToken(tokens.accessToken);
    const now = Date.now() / 1000;
    if (exp != null && exp - now < REFRESH_MARGIN_SECONDS && tokens.refreshToken != null) {
      try {
        return await this.refresh();
      } catch (error) {
        // Offline with a token that is still good: use it rather than fail early.
        if (error instanceof CoreError && error.name === "Offline" && exp > now) {
          return tokens.accessToken;
        }
        throw error;
      }
    }
    return tokens.accessToken;
  }

  private refresh(): Promise<string> {
    this.refreshing ??= this.doRefresh().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  private async doRefresh(): Promise<string> {
    const tokens = this.tokens;
    if (tokens?.refreshToken == null) {
      throw new CoreError("SessionExpired", "The session has expired. Log in again.");
    }
    const clientId = tokens.accessToken && decodeAccessToken(tokens.accessToken).clientId;
    const res = await this.postToken({
      grant_type: "refresh_token",
      client_id: clientId || CLIENT_ID,
      refresh_token: tokens.refreshToken,
    });
    const accessToken = prop(res.body, "access_token");
    if (res.status === 200 && typeof accessToken === "string") {
      const refreshToken = prop(res.body, "refresh_token");
      this.tokens = {
        accessToken,
        refreshToken: typeof refreshToken === "string" ? refreshToken : tokens.refreshToken,
      };
      await this.onTokens?.(this.tokens);
      return accessToken;
    }
    if ((res.status === 400 && prop(res.body, "error") === "invalid_grant") || res.status === 401) {
      await this.onSessionExpired?.();
      throw new CoreError("SessionExpired", "The session has expired. Log in again.");
    }
    throw new CoreError("ServerError", errorMessage(res.body, res.status));
  }

  private baseHeaders(): Headers {
    return new Headers({
      Accept: "application/json",
      "Device-Type": String(DEVICE_TYPE),
      "Device-Identifier": this.deviceId,
      "Bitwarden-Client-Name": CLIENT_NAME,
      "Bitwarden-Client-Version": CLIENT_VERSION,
    });
  }

  private jsonInit(method: string, body: unknown, token: string | null): RequestInit {
    const headers = this.baseHeaders();
    if (token != null) {
      headers.set("Authorization", `Bearer ${token}`);
    }
    if (method === "GET") {
      headers.set("Cache-Control", "no-store");
      headers.set("Pragma", "no-cache");
    }
    const init: RequestInit = { method, headers, cache: "no-store" };
    if (body !== undefined) {
      headers.set("Content-Type", "application/json; charset=utf-8");
      init.body = JSON.stringify(body);
    }
    return init;
  }

  private async fetchJson(url: string, init: RequestInit): Promise<JsonResponse> {
    let res: Response;
    try {
      res = await fetch(url, {
        ...init,
        credentials: "omit",
        mode: "same-origin",
        // The page's no-referrer policy gives same-origin POSTs a null Origin, which
        // the loopback proxy rejects. Send just the origin to our own proxy.
        referrer: location.origin,
        referrerPolicy: "same-origin",
        redirect: "error",
      });
    } catch {
      throw new CoreError("Offline", "No connection to the server");
    }
    const text = await res.text().catch(() => {
      throw new CoreError("Offline", "Connection interrupted");
    });
    let body: unknown = null;
    if (text !== "") {
      try {
        body = JSON.parse(text);
      } catch {
        body = null;
      }
    }
    // The proxy answers 502/504 when the server itself cannot be reached.
    if (res.status === 502 || res.status === 504) {
      throw new CoreError("Offline", "The server cannot be reached");
    }
    return { status: res.status, body };
  }
}

/** The server's own words for an error, from any of the shapes Bitwarden and Vaultwarden use. */
export function errorMessage(body: unknown, status: number): string {
  const model = prop(body, "errorModel");
  const fromModel = prop(model, "message");
  if (typeof fromModel === "string" && fromModel !== "") {
    return fromModel;
  }
  const validation = prop(body, "validationErrors");
  if (validation != null && typeof validation === "object") {
    const first = Object.values(validation as Record<string, unknown>).flat()[0];
    if (typeof first === "string") {
      return first;
    }
  }
  for (const name of ["message", "error_description", "error"]) {
    const value = prop(body, name);
    if (typeof value === "string" && value !== "") {
      return value;
    }
  }
  return `The server answered ${status}`;
}
