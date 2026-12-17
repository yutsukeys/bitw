import { LitElement } from "lit";

import type { ItemType, ServerId, VaultCore } from "../core/types";

/**
 * Components render into the light DOM so one global stylesheet styles everything and
 * nothing needs inline <style> (the site's CSP is strict about styles).
 */
export class Light extends LitElement {
  protected override createRenderRoot(): HTMLElement {
    return this;
  }
}

/**
 * Hash routes. Each in-app step records its depth in history.state so "back" inside the app
 * only goes back while there is an in-app page to go back to.
 */
export function navigate(path: string, replace = false): void {
  const depth = (history.state?.depth as number | undefined) ?? 0;
  if (replace) {
    history.replaceState({ depth }, "", `#${path}`);
  } else {
    history.pushState({ depth: depth + 1 }, "", `#${path}`);
  }
  window.dispatchEvent(new HashChangeEvent("hashchange"));
}

export function goBack(fallback = "/"): void {
  if (((history.state?.depth as number | undefined) ?? 0) > 0) {
    history.back();
  } else {
    navigate(fallback, true);
  }
}

let toastTimer = 0;
export function toast(text: string, bad = false): void {
  let el = document.getElementById("toast");
  if (!el) {
    el = document.createElement("div");
    el.id = "toast";
    el.setAttribute("role", "status");
    document.body.append(el);
  }
  el.textContent = text;
  el.classList.toggle("bad", bad);
  el.classList.add("on");
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el?.classList.remove("on"), 1600);
}

/** Reject a pending copy with this to drop it without a "could not copy" message. */
export const SKIP_COPY = new Error("skip");

/**
 * Copies text. A promise is accepted so a value that is still being decrypted can be copied
 * from the tap that asked for it: Safari only allows clipboard writes during a user gesture,
 * and a ClipboardItem holding a promise keeps that gesture.
 */
export async function copyText(
  value: string | Promise<string>,
  label = "Copied",
): Promise<boolean> {
  try {
    if (typeof value === "string") {
      await navigator.clipboard.writeText(value);
    } else if (typeof ClipboardItem !== "undefined" && navigator.clipboard.write) {
      const blob = value.then((text) => new Blob([text], { type: "text/plain" }));
      try {
        await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]);
      } catch {
        await blob.catch(() => undefined);
        // Engines without promise support in ClipboardItem still have the gesture briefly.
        await navigator.clipboard.writeText(await value);
      }
    } else {
      await navigator.clipboard.writeText(await value);
    }
    toast(label);
    return true;
  } catch {
    if (
      typeof value !== "string" &&
      (await value.then(
        () => false,
        (e) => e === SKIP_COPY,
      ))
    ) {
      return false;
    }
    toast("Could not copy", true);
    return false;
  }
}

export const confirmCardHelp =
  "To confirm on this device, open a locked card, tap Show expiry and enter your second password. Compare the expiry with your card, then tap “That's right” if it matches.";

export function errorText(e: unknown): string {
  const name = e instanceof Error ? e.name : "";
  switch (name) {
    case "Offline":
      return "No connection.";
    case "SessionExpired":
      return "Session expired. Log out and log in again.";
    case "NotEditable":
      return "This item can't be changed here.";
    case "SecondPasswordUnconfirmed":
      return confirmCardHelp;
    case "SecondPasswordWrong":
      return "Wrong second password.";
    case "InvalidCard":
      return "Check the card number (13–19 digits) and security code (3 or 4 digits if present).";
    case "ServerError":
      return e instanceof Error && e.message ? e.message : "The server refused the request.";
    default:
      return "Something went wrong. Please try again.";
  }
}

export const typeNames: Record<ItemType, string> = {
  login: "Login",
  card: "Card",
  identity: "Identity",
  note: "Note",
  sshKey: "SSH key",
  other: "Item",
};

export function serverLabel(core: VaultCore, id: ServerId): string {
  return core.servers.find((s) => s.id === id)?.label ?? id;
}

/** "4111 1111 1111 1111"; Amex style 4-6-5 for 15 digits. */
export function formatCardNumber(n: string): string {
  const d = n.replace(/\s+/g, "");
  if (!/^\d+$/.test(d)) {
    return n;
  }
  if (d.length === 15) {
    return `${d.slice(0, 4)} ${d.slice(4, 10)} ${d.slice(10)}`;
  }
  return d.replace(/(\d{4})(?=\d)/g, "$1 ");
}

export function relTime(date: Date | null): string {
  if (!date) {
    return "never";
  }
  const s = Math.round((Date.now() - date.getTime()) / 1000);
  if (s < 45) {
    return "just now";
  }
  const m = Math.round(s / 60);
  if (m < 60) {
    return `${m} min ago`;
  }
  const h = Math.round(m / 60);
  if (h < 24) {
    return `${h} h ago`;
  }
  return date.toLocaleDateString();
}

export function shortDate(iso: string | null): string {
  if (!iso) {
    return "";
  }
  const d = new Date(iso);
  return isNaN(d.getTime())
    ? ""
    : d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

/** A URI as a link target, or null when it is not a web address. */
export function launchUrl(uri: string): string | null {
  const u = uri.trim();
  if (/^https?:\/\//i.test(u)) {
    return u;
  }
  if (/^[a-z0-9.-]+\.[a-z]{2,}(\/|$)/i.test(u)) {
    return `https://${u}`;
  }
  return null;
}
