import type {
  PreviewStrings,
  VaultPreview,
  VaultPreviewRow,
  VaultPreviewSection,
} from "../../../vault/vault-preview.types";

import { VAULT_PREVIEW_DROP_EVENT, VAULT_RENDERED_EVENT } from "./vault-preview.events";
import {
  allItemsClose,
  allItemsOpen,
  autofillClose,
  autofillOpen,
  copyTemplate,
  fillTemplate,
  groupClose,
  groupOpen,
  headTemplate,
  ICON_OPEN,
  infoTemplate,
  launchTemplate,
  moreTemplate,
  otherSitesOpen,
  plainClose,
  rowTemplate,
  subheaderTemplate,
  tailTemplate,
  tipTemplate,
  typeTemplate,
  typesTemplate,
} from "./vault-preview.templates";

/**
 * The vault preview: the toolbar popup's vault list, drawn from the background before the full app
 * has started, so the list is there the moment the popup opens. It only draws. Whatever the user
 * clicks, types or scrolls before the app is ready is handed to the app, which handles it with all
 * of its own rules; the app's own page then replaces the preview (`bw-vault-rendered`).
 *
 * Shown only in the toolbar popup opening on the vault list; the background says when the vault
 * tab would show something else (locked, another page to resume, a kept search, ...).
 */

const ROW_HEIGHT = 45;
const ANSWER_TIMEOUT_MS = 150;
const GIVE_UP_MS = 8000;
const ROOT_ID = "vault-preview";

type Shown = Extract<VaultPreview, { show: true }>;

/** What the user did on the preview, replayed on the app's page. */
type Pending = { selector: string } | null;

const escape = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string,
  );

function iconHtml(row: VaultPreviewRow): string {
  const { image, imageEnabled, icon } = row.icon;
  const fallback = `<div class=""><i class="tw-text-muted bwi bwi-lg ${escape(icon)}"></i></div>`;
  if (!imageEnabled || image == null) {
    return ICON_OPEN + fallback + "</div>";
  }
  // As `app-vault-icon`: the type icon until the favicon has loaded, then the favicon.
  const img = `<img alt="" decoding="async" loading="lazy" class="tw-rounded-md tw-invisible tw-absolute tw-size-6" data-preview-favicon src="${escape(image)}">`;
  return ICON_OPEN + img + fallback + "</div>";
}

function rowHtml(t: PreviewStrings, row: VaultPreviewRow, autofill: boolean): string {
  const copy = copyTemplate(t).replace(
    'aria-label="',
    row.copyable ? 'aria-label="' : 'disabled="" aria-disabled="true" aria-label="',
  );
  const end =
    (autofill ? fillTemplate(t) : "") +
    (row.launch ? launchTemplate(t) : "") +
    copy +
    moreTemplate(t);
  const name = escape(row.name);
  const trailing = row.attachments
    ? '<bit-icon name="bwi-paperclip" aria-hidden="true" role="presentation" class="bwi-sm bwi bwi-paperclip"></bit-icon>'
    : "";
  return rowTemplate(
    escape(row.id),
    escape(row.title),
    iconHtml(row),
    name,
    escape(row.subtitle),
    end,
  ).replace(
    '<div slot="default-trailing" class="tw-flex tw-gap-1.5"></div>',
    `<div slot="default-trailing" class="tw-flex tw-gap-1.5">${trailing}</div>`,
  );
}

function groupsHtml(t: PreviewStrings, section: VaultPreviewSection, autofill: boolean): string {
  return section.groups
    .map(
      (group) =>
        (group.label ? subheaderTemplate(escape(group.label)) : "") +
        groupOpen +
        group.rows.map((row) => rowHtml(t, row, autofill)).join("") +
        groupClose(group.rows.length * ROW_HEIGHT),
    )
    .join("");
}

function pageHtml(p: Shown): string {
  const t = Object.fromEntries(
    Object.entries(p.strings).map(([k, v]) => [k, escape(v)]),
  ) as PreviewStrings;
  const tabs = p.types.map((type) => typeTemplate(type.type, escape(type.label))).join("");
  const s = p.suggestions;
  const suggestions =
    s.count > 0 || s.tip
      ? autofillOpen(
          t,
          escape(s.title),
          s.count,
          s.info ? infoTemplate(t) : "",
          s.tip ? tipTemplate(t) : "",
        ) +
        groupsHtml(t, s, true) +
        autofillClose
      : "";
  const other = p.otherSites
    ? otherSitesOpen(escape(p.otherSites.title), p.otherSites.count) +
      groupsHtml(t, p.otherSites, true) +
      plainClose
    : "";
  const all =
    allItemsOpen(escape(p.allItems.title), p.allItems.count) +
    groupsHtml(t, p.allItems, false) +
    allItemsClose;
  return headTemplate(t, typesTemplate(t, tabs)) + suggestions + other + all + tailTemplate(t);
}

/** The active tab's address. Callback form: Firefox's `chrome.*` returns no promises. */
function activeTabUrl(): Promise<string | undefined> {
  return new Promise((resolve) => {
    try {
      chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => resolve(tabs?.[0]?.url));
    } catch {
      resolve(undefined);
    }
  });
}

/** Asks the background for the preview: directly where it is a page (MV2), else by message. */
function fetchPreview(url: string | undefined): Promise<VaultPreview> {
  const msg = { tab: { url } };
  const direct = (
    chrome.extension?.getBackgroundPage?.() as
      | {
          bitwardenMain?: {
            vaultPreviewBackground?: { handle(m: unknown): Promise<VaultPreview> };
          };
        }
      | null
      | undefined
  )?.bitwardenMain?.vaultPreviewBackground;
  if (direct) {
    return direct.handle(msg);
  }
  return new Promise((resolve) => {
    // A service worker that is not running yet would answer only after the app is up anyway.
    const timer = setTimeout(() => resolve({ show: false }), ANSWER_TIMEOUT_MS);
    chrome.runtime.sendMessage({ command: "vaultPreview", ...msg }, (response) => {
      clearTimeout(timer);
      void chrome.runtime.lastError;
      resolve((response as { result?: VaultPreview } | undefined)?.result ?? { show: false });
    });
  });
}

/** A selector that finds the same control on the app's page as the one clicked on the preview. */
function selectorFor(target: Element, root: Element): string | null {
  const row = target.closest("bit-item[data-cipher-id]");
  if (row) {
    const id = `bit-item[data-cipher-id="${CSS.escape(row.getAttribute("data-cipher-id") ?? "")}"]`;
    if (target.closest("app-item-copy-actions")) {
      return `${id} app-item-copy-actions button`;
    }
    if (target.closest("app-item-more-options")) {
      return `${id} app-item-more-options button`;
    }
    if (target.closest('button[biticonbutton="bwi-external-link"]')) {
      return `${id} button[biticonbutton="bwi-external-link"]`;
    }
    if (target.closest("[data-bit-item-end-slot] button")) {
      return `${id} [data-bit-item-end-slot] bit-item-action:first-child button`;
    }
    return `${id} [bit-item-content]`;
  }
  for (let el: Element | null = target; el && el !== root; el = el.parentElement) {
    if (el.id && !el.id.startsWith("search-id") && !el.id.startsWith("bit-disclosure")) {
      return `#${CSS.escape(el.id)}`;
    }
    const testId = el.getAttribute("data-testid");
    if (testId) {
      return `[data-testid="${CSS.escape(testId)}"]`;
    }
    if (el.tagName === "BUTTON" && el.getAttribute("title")) {
      return `button[title="${CSS.escape(el.getAttribute("title") ?? "")}"]`;
    }
    if (el.tagName === "APP-POP-OUT") {
      return "app-pop-out button";
    }
    if (el.matches("app-vault-list-items-container#allItems > bit-section > section > button")) {
      return "app-vault-list-items-container#allItems > bit-section > section > button";
    }
  }
  return null;
}

/** Shows the preview, then hands over to the app's page when it is on screen. */
export function showVaultPreview(): void {
  const started = performance.now();
  let pending: Pending = null;
  let root: HTMLElement | null = null;
  let dropped = false;

  const remove = () => {
    dropped = true;
    root?.remove();
    root = null;
  };
  // Anything but the vault list first (lock, login, a resumed page): the preview goes, no replay.
  window.addEventListener(VAULT_PREVIEW_DROP_EVENT, remove, { once: true });
  setTimeout(remove, GIVE_UP_MS);

  const handOver = () => {
    if (root == null) {
      return;
    }
    const preview = root;
    const replay = pending;
    try {
      carryOver(preview);
    } finally {
      // Whatever happens above, the app's page must not stay covered.
      remove();
    }
    performance.mark?.("vault-preview-handover");
    if (replay) {
      // Rows in view render a frame after the scroll position is set.
      requestAnimationFrame(() =>
        requestAnimationFrame(() =>
          document.querySelector<HTMLElement>(`app-root ${replay.selector}`)?.click(),
        ),
      );
    }
  };
  /** The preview's scroll position and typed search, put on the app's page. */
  const carryOver = (preview: HTMLElement) => {
    const appScroll = document.querySelector<HTMLElement>(
      `app-root [data-testid="popup-layout-scroll-region"]`,
    );
    const previewScroll = preview.querySelector<HTMLElement>(
      '[data-testid="popup-layout-scroll-region"]',
    );
    if (appScroll && previewScroll) {
      appScroll.scrollTop = previewScroll.scrollTop;
    }
    const typed = preview.querySelector<HTMLInputElement>('input[type="search"]')?.value ?? "";
    const appSearch = document.querySelector<HTMLInputElement>('app-root input[type="search"]');
    if (appSearch && typed) {
      appSearch.value = typed;
      appSearch.dispatchEvent(new Event("input", { bubbles: true }));
      appSearch.focus();
    }
  };
  // The event comes after the page's first render; its rows can take one more frame.
  window.addEventListener(
    VAULT_RENDERED_EVENT,
    () => {
      const readyBy = performance.now() + 300;
      const check = () => {
        if (document.querySelector("app-root bit-item") || performance.now() > readyBy) {
          handOver();
        } else {
          requestAnimationFrame(check);
        }
      };
      check();
    },
    { once: true },
  );

  void (async () => {
    try {
      const preview = await fetchPreview(await activeTabUrl());
      if (!preview.show || dropped || performance.now() - started > GIVE_UP_MS) {
        return;
      }
      const el = document.createElement("div");
      el.id = ROOT_ID;
      // Only a picture of the page: the app's page, which replaces it, is the one to announce.
      el.setAttribute("aria-hidden", "true");
      el.style.cssText = "position:fixed;inset:0;z-index:2147483646;";
      el.innerHTML = pageHtml(preview);
      el.addEventListener(
        "load",
        (e) => {
          const img = e.target as HTMLImageElement;
          if (img.matches?.("img[data-preview-favicon]")) {
            img.classList.remove("tw-invisible", "tw-absolute");
            img.nextElementSibling?.remove();
          }
        },
        true,
      );
      el.addEventListener(
        "error",
        (e) =>
          (e.target as Element).matches?.("img[data-preview-favicon]") &&
          (e.target as Element).remove(),
        true,
      );
      el.addEventListener(
        "click",
        (e) => {
          const selector = selectorFor(e.target as Element, el);
          if (selector && !(e.target as Element).closest('input[type="search"]')) {
            pending = { selector };
          }
          e.preventDefault();
        },
        true,
      );
      document.body.appendChild(el);
      root = el;
      performance.mark?.("vault-preview-shown");
      el.querySelector<HTMLInputElement>('input[type="search"]')?.focus();
    } catch {
      // No preview; the app opens as it always did.
    }
  })();
}
