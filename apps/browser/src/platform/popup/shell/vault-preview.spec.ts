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
const frames = () => new Promise((resolve) => setTimeout(resolve, 50));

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
