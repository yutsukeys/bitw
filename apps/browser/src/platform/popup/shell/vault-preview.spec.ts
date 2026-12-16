import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { VaultPreview, VaultPreviewRow } from "../../../vault/vault-preview.types";

import { showVaultPreview } from "./vault-preview";
import { VAULT_PREVIEW_DROP_EVENT, VAULT_RENDERED_EVENT } from "./vault-preview.events";

const row = (id: string, name: string, extra: Partial<VaultPreviewRow> = {}): VaultPreviewRow => ({
  id,
  name,
  subtitle: "user",
  title: `View item - ${name}`,
  icon: { imageEnabled: false, image: null, icon: "bwi-globe" },
  launch: false,
  copyable: true,
  attachments: false,
  ...extra,
});

const strings = new Proxy({}, { get: (_, key) => String(key) }) as any;

function preview(rows: VaultPreviewRow[]): VaultPreview {
  return {
    show: true,
    strings,
    types: [{ type: 1, label: "Login" }],
    suggestions: { title: "Autofill suggestions", count: 0, tip: false, info: false, groups: [] },
    allItems: { title: "All items", count: rows.length, groups: [{ rows }] },
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
/** Long enough for the hand-over, which waits until the app's page has stopped changing. */
const frames = () => new Promise((resolve) => setTimeout(resolve, 200));

it("keeps numeric and passkey tabs when regenerating the preview", () => {
  const generator = readFileSync(
    resolve(__dirname, "../../../../scripts/gen-vault-preview-templates.py"),
    "utf8",
  );
  const template = readFileSync(resolve(__dirname, "vault-preview.templates.ts"), "utf8");
  const signature = "typeTemplate = (type: number | string, label: string)";
  expect(template).toContain(signature);
  expect(generator).toContain(signature);
});

describe("showVaultPreview", () => {
  let answer: VaultPreview;

  beforeEach(() => {
    document.body.innerHTML = "<app-root></app-root>";
    answer = preview([row("1", "One")]);
    (globalThis as any).CSS ??= {};
    (globalThis as any).CSS.escape ??= (v: string) => v.replace(/["\\]/g, "\\$&");
    (globalThis as any).chrome = {
      tabs: {
        query: (_: unknown, cb: (tabs: { url: string }[]) => void) =>
          cb([{ url: "https://example.com/" }]),
      },
      extension: {
        getBackgroundPage: () => ({
          bitwardenMain: { vaultPreviewBackground: { handle: jest.fn(async () => answer) } },
        }),
      },
      runtime: {},
    };
  });

  afterEach(() => {
    window.dispatchEvent(new Event(VAULT_PREVIEW_DROP_EVENT));
    delete (globalThis as any).chrome;
  });

  it("draws the list over the page, hidden from assistive technology", async () => {
    showVaultPreview();
    await flush();

    const root = document.getElementById("vault-preview");
    expect(root?.getAttribute("aria-hidden")).toBe("true");
    expect(root?.querySelectorAll("bit-item[data-cipher-id]")).toHaveLength(1);
    expect(root?.querySelector('[data-testid="item-name"]')?.textContent).toBe("One");
  });

  it("shows names as text, never as markup", async () => {
    answer = preview([
      row("1", '<img src=x onerror="alert(1)">', {
        subtitle: "<b>bold</b>",
        title: '"><script>x()</script>',
      }),
    ]);

    showVaultPreview();
    await flush();

    const root = document.getElementById("vault-preview")!;
    expect(root.querySelector("img[onerror], script, b")).toBeNull();
    expect(root.querySelector('[data-testid="item-name"]')?.textContent).toBe(
      '<img src=x onerror="alert(1)">',
    );
    expect(root.querySelector("[bit-item-content]")?.getAttribute("title")).toBe(
      '"><script>x()</script>',
    );
  });

  it("sizes a long list by its full count and gives suggestions their Fill button", async () => {
    answer = {
      show: true,
      strings,
      types: [],
      suggestions: {
        title: "Autofill suggestions",
        count: 1,
        tip: false,
        info: false,
        groups: [{ rows: [row("s", "Suggested", { fillTitle: "Autofill - Suggested" })] }],
      },
      allItems: {
        title: "All items",
        count: 300,
        groups: [{ rows: [row("1", "One")], total: 300 }],
      },
    };

    showVaultPreview();
    await flush();

    const root = document.getElementById("vault-preview")!;
    const spacers = [...root.querySelectorAll<HTMLElement>(".cdk-virtual-scroll-spacer")];
    expect(spacers.map((s) => s.style.height)).toEqual(["45px", "13500px"]);
    const fill = root.querySelectorAll(".fv-fill");
    expect(fill).toHaveLength(1);
    expect(fill[0].getAttribute("title")).toBe("Autofill - Suggested");
    // The scroll layout does not wait for the app's stylesheet.
    expect(
      root.querySelector<HTMLElement>(".cdk-virtual-scroll-content-wrapper")!.style.position,
    ).toBe("absolute");
  });

  it("draws nothing when the background says no", async () => {
    answer = { show: false };

    showVaultPreview();
    await flush();

    expect(document.getElementById("vault-preview")).toBeNull();
  });

  it("goes without replaying anything when the app opens another page", async () => {
    showVaultPreview();
    await flush();

    window.dispatchEvent(new Event(VAULT_PREVIEW_DROP_EVENT));

    expect(document.getElementById("vault-preview")).toBeNull();
  });

  it("keeps covering the app's page until its icons are drawn", async () => {
    showVaultPreview();
    await flush();
    document.querySelector("app-root")!.innerHTML =
      '<bit-item data-cipher-id="1"><app-vault-icon><div></div></app-vault-icon></bit-item>';

    window.dispatchEvent(new Event(VAULT_RENDERED_EVENT));
    await frames();

    expect(document.getElementById("vault-preview")).not.toBeNull();

    document.querySelector("app-root app-vault-icon div")!.innerHTML = '<i class="bwi"></i>';
    await frames();

    expect(document.getElementById("vault-preview")).toBeNull();
  });

  it("passes the search field's focus on, so the focus ring never goes out", async () => {
    showVaultPreview();
    await flush();
    document
      .getElementById("vault-preview")!
      .querySelector<HTMLInputElement>('input[type="search"]')!
      .focus();
    document.querySelector("app-root")!.innerHTML =
      '<input type="search"><bit-item data-cipher-id="1"></bit-item>';

    window.dispatchEvent(new Event(VAULT_RENDERED_EVENT));
    await frames();

    expect(document.activeElement).toBe(document.querySelector('app-root input[type="search"]'));
  });

  it("keeps the app's page from taking the focus while the preview covers it", async () => {
    showVaultPreview();
    await flush();

    expect(document.querySelector("app-root")!.hasAttribute("inert")).toBe(true);

    window.dispatchEvent(new Event(VAULT_PREVIEW_DROP_EVENT));

    expect(document.querySelector("app-root")!.hasAttribute("inert")).toBe(false);
  });

  it("hands a click and the typed search over to the app's page", async () => {
    showVaultPreview();
    await flush();
    const root = document.getElementById("vault-preview")!;
    const input = root.querySelector<HTMLInputElement>('input[type="search"]')!;
    input.value = "on";
    root
      .querySelector<HTMLElement>('bit-item[data-cipher-id="1"] app-item-more-options button')!
      .click();

    // The app's page, as it renders under the preview.
    document.querySelector("app-root")!.innerHTML =
      '<input type="search"><bit-item data-cipher-id="1"><app-item-more-options><button id="app-more"></button></app-item-more-options></bit-item>';
    const appMore = document.getElementById("app-more")!;
    const clicked = jest.fn();
    appMore.addEventListener("click", clicked);
    const appSearch = document.querySelector<HTMLInputElement>('app-root input[type="search"]')!;
    const typed = jest.fn();
    appSearch.addEventListener("input", typed);

    window.dispatchEvent(new Event(VAULT_RENDERED_EVENT));
    await frames();

    expect(document.getElementById("vault-preview")).toBeNull();
    expect(appSearch.value).toBe("on");
    expect(typed).toHaveBeenCalled();
    expect(clicked).toHaveBeenCalledTimes(1);
  });
});
