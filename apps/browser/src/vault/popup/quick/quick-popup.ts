/**
 * The quick popup (popup/quick.html): the toolbar popup's first view. It draws the vault from the
 * background's decrypted state without loading the Angular app (about 7.5 MB of script and an 8.7 MB
 * WASM module), so it opens in tens of milliseconds instead of about a second. Everything it does
 * not do itself (editing, new items, the generator, settings, the lock screen, items that need the
 * master password) opens the full app, popup/index.html, in the same popup.
 *
 * Kept free of app imports: only types and the dependency-free popup shell helpers.
 */
import { styleShell } from "../../../platform/popup/shell/popup-shell";
import type {
  QuickPopupCopyField,
  QuickPopupDetail,
  QuickPopupReprompt,
  QuickPopupRow,
  QuickPopupState,
} from "../../background/quick-popup.background";

const CipherType = { Login: 1, SecureNote: 2, Card: 3, Identity: 4, SshKey: 5 } as const;
type Tab = { id: number; url: string };
type Unlocked = Extract<QuickPopupState, { status: "unlocked" }>;

const t = (key: string, subs?: string | string[]) => chrome.i18n.getMessage(key, subs) || key;

// ---------- talking to the background ----------

type QuickPopupService = { handle(msg: object): Promise<unknown> };

/** Firefox (MV2): the background page is in reach, so calls skip the message channel. */
function directService(): QuickPopupService | null {
  try {
    const page = chrome.extension?.getBackgroundPage?.() as
      { bitwardenMain?: { quickPopupBackground?: QuickPopupService } } | null | undefined;
    return page?.bitwardenMain?.quickPopupBackground ?? null;
  } catch {
    return null;
  }
}

async function call<T>(msg: Record<string, unknown>): Promise<T> {
  const direct = directService();
  if (direct) {
    return (await direct.handle(msg)) as T;
  }
  const response = await new Promise<{ result?: T } | undefined>((resolve, reject) =>
    chrome.runtime.sendMessage({ command: "quickPopup", ...msg }, (r?: { result?: T }) =>
      chrome.runtime.lastError ? reject(new Error(chrome.runtime.lastError.message)) : resolve(r),
    ),
  );
  return response?.result as T;
}

/**
 * The active tab. Callback form on purpose: Firefox's `chrome.*` namespace does not return
 * promises (only `browser.*` does), so `await chrome.tabs.query(...)` gets `undefined` there.
 */
const activeTab = () =>
  new Promise<chrome.tabs.Tab | undefined>((resolve) =>
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => resolve(tabs?.[0])),
  );

const isReprompt = (value: unknown): value is QuickPopupReprompt =>
  !!value && (value as QuickPopupReprompt).reprompt === true;

// ---------- the full app ----------

/**
 * Opens a route of the full app in this popup. Without a route the full app picks its page: the
 * login or unlock page, or the page the popup was just left on.
 */
function openFull(route = "") {
  if (!route) {
    window.location.href = "index.html";
    return;
  }
  const go = () => {
    window.location.href = `index.html#/${route}`;
  };
  // The full app replays its remembered routes on start, which would replace this one.
  call({ op: "forgetRoutes" }).then(go, go);
}

/** Hands an item that needs the master password to the full app, which asks for it first. */
function openWithReprompt(row: { id: string; type: number }, action: string) {
  openFull(`view-cipher?cipherId=${encodeURIComponent(row.id)}&type=${row.type}&action=${action}`);
}

// ---------- DOM helpers ----------

function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<Record<string, string>> = {},
  ...children: (Node | string | null | undefined | false)[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null) {
      continue;
    }
    if (k === "class") {
      el.className = v;
    } else if (k === "text") {
      el.textContent = v;
    } else {
      el.setAttribute(k, v);
    }
  }
  for (const c of children) {
    if (c != null && c !== false) {
      el.append(c);
    }
  }
  return el;
}

const SVG = {
  search:
    '<svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path fill="currentColor" fill-rule="evenodd" d="M6.75 1.5a5.25 5.25 0 1 0 3.21 9.4l3.32 3.32a.75.75 0 1 0 1.06-1.06l-3.32-3.32A5.25 5.25 0 0 0 6.75 1.5ZM3 6.75a3.75 3.75 0 1 1 7.5 0 3.75 3.75 0 0 1-7.5 0Z" clip-rule="evenodd"/></svg>',
  plus: '<svg width="18" height="18" viewBox="0 0 16 16" fill="none"><path fill="currentColor" d="M8.75 2.75a.75.75 0 0 0-1.5 0v4.5h-4.5a.75.75 0 0 0 0 1.5h4.5v4.5a.75.75 0 0 0 1.5 0v-4.5h4.5a.75.75 0 0 0 0-1.5h-4.5v-4.5Z"/></svg>',
  list: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none"><rect x="2" y="2" width="12" height="12" rx="2" stroke="currentColor" stroke-width="1.4"/><path stroke="currentColor" stroke-width="1.4" stroke-linecap="round" d="M5 5.5h6M5 8h6M5 10.5h4"/></svg>',
  lock: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none"><rect x="3" y="7" width="10" height="7" rx="1.6" stroke="currentColor" stroke-width="1.4"/><path stroke="currentColor" stroke-width="1.4" d="M5.25 7V5a2.75 2.75 0 0 1 5.5 0v2"/><circle cx="8" cy="10.5" r="1" fill="currentColor"/></svg>',
  copy: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none"><rect x="5" y="5" width="8.5" height="9" rx="1.5" stroke="currentColor" stroke-width="1.4"/><path stroke="currentColor" stroke-width="1.4" d="M3.5 11V3.5A1.5 1.5 0 0 1 5 2h6"/></svg>',
  more: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none"><circle cx="8" cy="3.5" r="1.3" fill="currentColor"/><circle cx="8" cy="8" r="1.3" fill="currentColor"/><circle cx="8" cy="12.5" r="1.3" fill="currentColor"/></svg>',
  back: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" d="M10 3 5 8l5 5"/></svg>',
  eye: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path stroke="currentColor" stroke-width="1.4" d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8Z"/><circle cx="8" cy="8" r="2" stroke="currentColor" stroke-width="1.4"/></svg>',
  open: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path stroke="currentColor" stroke-width="1.4" stroke-linecap="round" d="M9 2.5h4.5V7M13.5 2.5 7.5 8.5M11.5 9.5v3a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1h3"/></svg>',
  globe:
    '<svg width="20" height="20" viewBox="0 0 16 16" fill="none"><circle cx="8" cy="8" r="6.3" stroke="currentColor" stroke-width="1.2"/><path stroke="currentColor" stroke-width="1.2" d="M1.7 8h12.6M8 1.7c1.9 2 1.9 10.6 0 12.6M8 1.7c-1.9 2-1.9 10.6 0 12.6"/></svg>',
  card: '<svg width="20" height="20" viewBox="0 0 16 16" fill="none"><rect x="1.5" y="3.5" width="13" height="9" rx="1.5" stroke="currentColor" stroke-width="1.2"/><path stroke="currentColor" stroke-width="1.2" d="M1.5 6.5h13M4 10h3"/></svg>',
  id: '<svg width="20" height="20" viewBox="0 0 16 16" fill="none"><rect x="1.5" y="3" width="13" height="10" rx="1.5" stroke="currentColor" stroke-width="1.2"/><circle cx="5.5" cy="7.3" r="1.5" stroke="currentColor" stroke-width="1.2"/><path stroke="currentColor" stroke-width="1.2" d="M3.3 11c.5-1.3 3.9-1.3 4.4 0M9.5 6.5h3M9.5 9h3"/></svg>',
  note: '<svg width="20" height="20" viewBox="0 0 16 16" fill="none"><path stroke="currentColor" stroke-width="1.2" d="M3 2.5h7l3 3v8H3z"/><path stroke="currentColor" stroke-width="1.2" d="M5.5 7.5h5M5.5 10h5"/></svg>',
  key: '<svg width="20" height="20" viewBox="0 0 16 16" fill="none"><circle cx="5.5" cy="10.5" r="3" stroke="currentColor" stroke-width="1.2"/><path stroke="currentColor" stroke-width="1.2" stroke-linecap="round" d="m7.6 8.4 5.4-5.4M11 5l1.5 1.5"/></svg>',
  vault:
    '<svg width="22" height="22" viewBox="0 0 16 16" fill="none"><rect x="2" y="2.5" width="12" height="10.5" rx="1.6" stroke="currentColor" stroke-width="1.3"/><circle cx="8.5" cy="7.7" r="2.2" stroke="currentColor" stroke-width="1.3"/><path stroke="currentColor" stroke-width="1.3" d="M4.5 13v1.2M11.5 13v1.2M4.6 6v3.4"/></svg>',
  generator:
    '<svg width="22" height="22" viewBox="0 0 16 16" fill="none"><path stroke="currentColor" stroke-width="1.3" stroke-linecap="round" d="M13.4 6.5A5.6 5.6 0 0 0 3 5M2.6 9.5A5.6 5.6 0 0 0 13 11M3 2.5V5h2.5M13 13.5V11h-2.5"/><circle cx="8" cy="8" r="1.2" fill="currentColor"/></svg>',
  settings:
    '<svg width="22" height="22" viewBox="0 0 16 16" fill="none"><circle cx="8" cy="8" r="2.2" stroke="currentColor" stroke-width="1.3"/><path stroke="currentColor" stroke-width="1.3" d="M8 1.5v1.8M8 12.7v1.8M14.5 8h-1.8M3.3 8H1.5M12.6 3.4l-1.3 1.3M4.7 11.3l-1.3 1.3M12.6 12.6l-1.3-1.3M4.7 4.7 3.4 3.4"/></svg>',
};

function svg(name: keyof typeof SVG): HTMLElement {
  const span = document.createElement("span");
  span.style.display = "contents";
  span.innerHTML = SVG[name]; // static strings from this file only
  return span;
}

function iconButton(name: keyof typeof SVG, label: string, onClick: (e: MouseEvent) => void) {
  const b = h("button", { type: "button", class: "q-ib", title: label, "aria-label": label });
  b.append(svg(name));
  b.addEventListener("click", (e) => {
    e.stopPropagation();
    onClick(e);
  });
  return b;
}

function typeIcon(type: number): keyof typeof SVG {
  return type === CipherType.Card
    ? "card"
    : type === CipherType.Identity
      ? "id"
      : type === CipherType.SecureNote
        ? "note"
        : type === CipherType.SshKey
          ? "key"
          : "globe";
}

function cipherIcon(row: { type: number; icon?: QuickPopupRow["icon"] }): HTMLElement {
  const box = h("span", { class: "q-icon", "aria-hidden": "true" });
  const image = row.icon?.imageEnabled ? row.icon.image : undefined;
  if (image) {
    const img = h("img", { alt: "", src: image, loading: "lazy" });
    img.addEventListener("error", () => img.replaceWith(svg(typeIcon(row.type))), { once: true });
    box.append(img);
  } else {
    box.append(svg(typeIcon(row.type)));
  }
  return box;
}

let toastTimer: number | undefined;
function toast(text: string) {
  document.querySelector(".q-toast")?.remove();
  const el = h("div", { class: "q-toast", role: "status", text });
  document.body.append(el);
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.remove(), 1600);
}

function closeMenu() {
  document.querySelector(".q-menu")?.remove();
}

function openMenu(anchor: HTMLElement, items: { label: string; run: () => void }[]) {
  closeMenu();
  const menu = h("div", { class: "q-menu", role: "menu" });
  for (const item of items) {
    const b = h("button", { type: "button", role: "menuitem", text: item.label });
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      closeMenu();
      item.run();
    });
    menu.append(b);
  }
  document.body.append(menu);
  const r = anchor.getBoundingClientRect();
  const width = menu.offsetWidth;
  menu.style.left = `${Math.max(8, Math.min(r.right - width, window.innerWidth - width - 8))}px`;
  const below = r.bottom + 4;
  menu.style.top =
    below + menu.offsetHeight > window.innerHeight - 8
      ? `${Math.max(8, r.top - menu.offsetHeight - 4)}px`
      : `${below}px`;
  (menu.querySelector("button") as HTMLButtonElement | null)?.focus();
}

document.addEventListener("click", closeMenu);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && document.querySelector(".q-menu")) {
    e.preventDefault();
    closeMenu();
  }
});

// ---------- actions ----------

const COPY_LABEL: Record<QuickPopupCopyField, string> = {
  username: "username",
  password: "password",
  totp: "verificationCodeTotp",
};
const COPY_ACTION: Record<QuickPopupCopyField, string> = {
  username: "copy-username",
  password: "copy-password",
  totp: "copy-totp",
};

async function writeClipboard(value: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    return false;
  }
}

async function copyField(row: QuickPopupRow | QuickPopupDetail, field: QuickPopupCopyField) {
  const result = await call<{ value?: string } | QuickPopupReprompt>({
    op: "copy",
    id: row.id,
    field,
  });
  if (isReprompt(result)) {
    openWithReprompt(row, COPY_ACTION[field]);
    return;
  }
  if (result?.value && (await writeClipboard(result.value))) {
    toast(t("valueCopied", t(COPY_LABEL[field])));
  }
}

/** Copies a value the page already shows (websites, card fields); the background clears it later. */
async function copyShown(value: string, labelKey: string) {
  if (await writeClipboard(value)) {
    toast(t("valueCopied", t(labelKey)));
    void chrome.runtime.sendMessage({ command: "clearClipboard", clipboardValue: value });
  }
}

async function fill(row: QuickPopupRow) {
  if (!state.tab) {
    return;
  }
  const result = await call<{ filled: boolean; totp?: string } | QuickPopupReprompt>({
    op: "fill",
    id: row.id,
    tab: state.tab,
  });
  if (isReprompt(result)) {
    openWithReprompt(row, "autofill");
    return;
  }
  if (!result?.filled) {
    toast(t("autofillError"));
    return;
  }
  if (result.totp) {
    await writeClipboard(result.totp);
  }
  window.close();
}

function copyActions(row: QuickPopupRow): { label: string; run: () => void }[] {
  const items: { label: string; run: () => void }[] = [];
  if (row.canCopyUsername) {
    items.push({ label: t("copyUsername"), run: () => void copyField(row, "username") });
  }
  if (row.canCopyPassword) {
    items.push({ label: t("copyPassword"), run: () => void copyField(row, "password") });
  }
  if (row.canCopyTotp) {
    items.push({ label: t("copyVerificationCode"), run: () => void copyField(row, "totp") });
  }
  return items;
}

// ---------- state ----------

const state: {
  data?: Unlocked;
  tab?: Tab;
  query: string;
  type: number | null;
  listScroll: number;
} = { query: "", type: null, listScroll: 0 };

const TYPES: [number | null, string][] = [
  [null, "all"],
  [CipherType.Login, "typeLogin"],
  [CipherType.Card, "typeCard"],
  [CipherType.Identity, "typeIdentity"],
  [CipherType.SecureNote, "typeNote"],
  [CipherType.SshKey, "typeSshKey"],
];

function matches(row: QuickPopupRow): boolean {
  if (state.type != null && row.type !== state.type) {
    return false;
  }
  const terms = state.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return terms.every((term) => row.searchText.includes(term));
}

// ---------- list view ----------

const main = () => document.querySelector(".q-main") as HTMLElement;

function rowElement(row: QuickPopupRow, mode: "fill" | "view"): HTMLElement {
  const sub = row.host ? [row.subtitle, row.host].filter(Boolean).join(" · ") : row.subtitle;
  const el = h(
    "div",
    { class: "q-row", role: "button", tabindex: "0", title: row.name },
    cipherIcon(row),
    h(
      "span",
      { class: "q-text" },
      h("span", { class: "q-name", text: row.name }),
      sub ? h("span", { class: "q-sub", text: sub }) : null,
    ),
  );
  const acts = h("span", { class: "q-acts" });
  const copies = copyActions(row);
  if (copies.length === 1) {
    acts.append(iconButton("copy", copies[0].label, () => copies[0].run()));
  } else if (copies.length > 1) {
    acts.append(
      iconButton("copy", t("copy"), (e) => openMenu(e.currentTarget as HTMLElement, copies)),
    );
  }
  if (mode === "fill") {
    acts.append(iconButton("more", t("view"), () => void showDetail(row)));
  }
  el.append(acts);
  const activate = (): void => {
    void (mode === "fill" ? fill(row) : showDetail(row));
  };
  el.addEventListener("click", activate);
  el.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      activate();
    }
  });
  return el;
}

function section(title: string, count: number | null): HTMLElement {
  return h(
    "div",
    { class: "q-sec" },
    h("span", { text: title }),
    count != null ? h("span", { text: String(count) }) : null,
  );
}

/** Appends rows in batches as the list scrolls, so a vault of thousands opens as fast as twenty. */
function appendRows(container: HTMLElement, rows: QuickPopupRow[], mode: "fill" | "view") {
  const BATCH = 80;
  let next = 0;
  const sentinel = h("div", { "aria-hidden": "true" });
  const more = () => {
    const end = Math.min(rows.length, next + BATCH);
    const frag = document.createDocumentFragment();
    for (; next < end; next++) {
      frag.append(rowElement(rows[next], mode));
    }
    sentinel.before(frag);
    if (next >= rows.length) {
      observer.disconnect();
      sentinel.remove();
    }
  };
  const observer = new IntersectionObserver(
    (entries) => entries.some((e) => e.isIntersecting) && more(),
    { root: main(), rootMargin: "400px" },
  );
  container.append(sentinel);
  more();
  if (next < rows.length) {
    observer.observe(sentinel);
  }
}

function renderList() {
  const data = state.data!;
  const body = main();
  body.replaceChildren();
  const searching = state.query.trim() !== "";
  if (searching) {
    const results = data.items.filter(matches);
    body.append(section(t("searchResults"), results.length));
    if (results.length === 0) {
      body.append(h("p", { class: "q-empty", text: t("noItemsMatchSearch") }));
    } else {
      appendRows(body, results, "view");
    }
    return;
  }
  const suggestions = data.suggestions.filter(matches);
  if (suggestions.length) {
    body.append(section(t("autofillSuggestions"), suggestions.length));
    suggestions.forEach((r) => body.append(rowElement(r, "fill")));
  }
  const others = data.otherSites.filter(matches);
  if (others.length && data.otherSitesHeading) {
    body.append(
      section(t(data.otherSitesHeading.key, data.otherSitesHeading.value), others.length),
    );
    others.forEach((r) => body.append(rowElement(r, "fill")));
  }
  const all = data.items.filter(matches);
  body.append(section(t("allItems"), all.length));
  if (all.length === 0) {
    body.append(h("p", { class: "q-empty", text: t("noItemsInList") }));
  } else {
    appendRows(body, all, "view");
  }
}

function renderChrome() {
  const head = h("header", { class: "q-head" }, h("h1", { class: "q-title", text: t("vault") }));
  const add = iconButton("plus", t("newItem"), () =>
    openFull("add-cipher?type=1&prefillNameAndURIFromTab=true"),
  );
  add.classList.add("q-acc");
  head.append(
    add,
    iconButton("list", t("manageItems"), () => {
      void chrome.tabs.create({
        url: chrome.runtime.getURL("popup/index.html?uilocation=tab#/manage"),
      });
      window.close();
    }),
    iconButton("lock", t("lock"), async () => {
      await call({ op: "lock" });
      openFull("lock");
    }),
  );

  const input = h("input", {
    type: "search",
    id: "quick-popup_input_search",
    placeholder: t("search"),
    "aria-label": t("search"),
    autocomplete: "off",
    spellcheck: "false",
  });
  input.addEventListener("input", () => {
    state.query = input.value;
    renderList();
  });
  const search = h("label", { class: "q-search" }, svg("search"), input);

  const types = h("div", { class: "q-types", role: "group", "aria-label": t("type") });
  for (const [value, key] of TYPES) {
    const b = h("button", {
      type: "button",
      class: "q-type" + (state.type === value ? " q-on" : ""),
      "aria-pressed": String(state.type === value),
      text: t(key),
    });
    b.addEventListener("click", () => {
      state.type = value;
      types.querySelectorAll(".q-type").forEach((x) => {
        const on = x === b;
        x.classList.toggle("q-on", on);
        x.setAttribute("aria-pressed", String(on));
      });
      renderList();
    });
    types.append(b);
  }

  const nav = h("nav", { class: "q-nav" });
  const navItem = (icon: keyof typeof SVG, key: string, route: string | null) => {
    const b = h("button", { type: "button", class: route == null ? "q-on" : "" });
    b.append(svg(icon), h("span", { text: t(key) }));
    if (route != null) {
      b.addEventListener("click", () => openFull(route));
    }
    return b;
  };
  nav.append(
    navItem("vault", "vault", null),
    navItem("generator", "generator", "tabs/generator"),
    navItem("settings", "settings", "tabs/settings"),
  );

  document.body.replaceChildren(
    head,
    h("div", { class: "q-tools" }, search, types),
    h("main", { class: "q-main" }),
    nav,
  );
  input.focus();
}

// ---------- detail view ----------

let totpTimer: number | undefined;

async function showDetail(row: QuickPopupRow) {
  const detail = await call<QuickPopupDetail | QuickPopupReprompt | null>({
    op: "detail",
    id: row.id,
  });
  if (isReprompt(detail)) {
    openWithReprompt(row, "show-autofill-button");
    return;
  }
  if (detail == null) {
    return;
  }
  state.listScroll = main().scrollTop;
  const body = main();
  body.replaceChildren();
  // Search and type tabs belong to the list; in the detail they would look like they searched it.
  const tools = document.querySelector<HTMLElement>(".q-tools");
  if (tools) {
    tools.hidden = true;
  }

  const goBack = (): void => {
    clearInterval(totpTimer);
    document.removeEventListener("keydown", onKey);
    if (tools) {
      tools.hidden = false;
    }
    renderList();
    main().scrollTop = state.listScroll;
  };
  const onKey = (e: KeyboardEvent): void => {
    // An open copy menu takes Escape first (its listener runs earlier and prevents the default).
    if (e.key === "Escape" && !e.defaultPrevented) {
      e.preventDefault();
      goBack();
    }
  };
  document.addEventListener("keydown", onKey);
  const back = iconButton("back", t("back"), goBack);
  const head = h(
    "div",
    { class: "q-detail-head" },
    back,
    cipherIcon({ type: detail.type, icon: detail.icon }),
    h("h2", { class: "q-detail-name", text: detail.name }),
  );
  if (state.tab && detail.type === CipherType.Login) {
    const fillBtn = h("button", { type: "button", class: "q-btn", text: t("autofillVerb") });
    fillBtn.addEventListener("click", () => void fill(row));
    head.append(fillBtn);
  }
  if (detail.canEdit) {
    const edit = h("button", { type: "button", class: "q-btn q-btn-ghost", text: t("edit") });
    edit.addEventListener("click", () =>
      openFull(`edit-cipher?cipherId=${encodeURIComponent(detail.id)}&type=${detail.type}`),
    );
    head.append(edit);
  }
  body.append(head);

  const field = (
    labelKey: string,
    value: string,
    opts: { secret?: boolean; mono?: boolean; copy?: () => void; open?: string } = {},
  ) => {
    const shown = h("span", {
      class: "q-value" + (opts.mono || opts.secret ? " q-mono" : ""),
      text: opts.secret ? "••••••••" : value,
    });
    const row = h(
      "div",
      { class: "q-field" },
      h("span", { class: "q-text" }, h("span", { class: "q-label", text: t(labelKey) }), shown),
    );
    if (opts.secret) {
      let visible = false;
      row.append(
        iconButton("eye", t("toggleVisibility"), () => {
          visible = !visible;
          shown.textContent = visible ? value : "••••••••";
        }),
      );
    }
    if (opts.open) {
      const url = opts.open;
      row.append(
        iconButton("open", t("launch"), () => {
          void chrome.tabs.create({ url });
          window.close();
        }),
      );
    }
    row.append(
      iconButton("copy", t("copy"), () =>
        opts.copy ? opts.copy() : void copyShown(value, labelKey),
      ),
    );
    body.append(row);
    return shown;
  };

  if (detail.username) {
    field("username", detail.username, { copy: () => void copyField(detail, "username") });
  }
  if (detail.password) {
    field("password", detail.password, {
      secret: true,
      copy: () => void copyField(detail, "password"),
    });
  }
  if (detail.hasTotp) {
    const shown = field("verificationCodeTotp", "", {
      mono: true,
      copy: () => void copyField(detail, "totp"),
    });
    const refresh = async () => {
      const code = await call<{ code?: string; period?: number }>({ op: "totp", id: detail.id });
      if (code?.code) {
        const period = code.period ?? 30;
        const left = period - (Math.floor(Date.now() / 1000) % period);
        shown.textContent = `${code.code.slice(0, 3)} ${code.code.slice(3)}  ·  ${left}s`;
      }
    };
    void refresh();
    totpTimer = window.setInterval((): void => {
      void refresh();
    }, 1000);
  }
  for (const uri of detail.uris) {
    field("website", uri.uri, { open: uri.launchUri });
  }
  if (detail.card) {
    const c = detail.card;
    if (c.cardholderName) {
      field("cardholderName", c.cardholderName);
    }
    if (c.number) {
      field("number", c.number, { secret: true });
    }
    if (c.expiration) {
      field("expiration", c.expiration);
    }
    if (c.code) {
      field("securityCode", c.code, { secret: true });
    }
  }
  if (detail.identity) {
    const i = detail.identity;
    if (i.fullName) {
      field("name", i.fullName);
    }
    if (i.username) {
      field("username", i.username);
    }
    if (i.email) {
      field("email", i.email);
    }
    if (i.phone) {
      field("phone", i.phone);
    }
  }
  if (detail.notes) {
    const notes = field("notes", detail.notes);
    notes.classList.add("q-notes");
  }
  body.scrollTop = 0;
}

// ---------- start ----------

async function start() {
  styleShell();
  try {
    const active = await activeTab();
    if (active?.id != null && active.url) {
      state.tab = { id: active.id, url: active.url };
    }
    const data = await call<QuickPopupState>({ op: "state", tab: state.tab });
    if (data?.status !== "unlocked") {
      // Login and unlock live in the full app, and so does a page the popup was just left on
      // (the full app's root route reopens it).
      openFull();
      return;
    }
    state.data = data as Unlocked;
    renderChrome();
    renderList();
  } catch {
    // Anything unexpected: the full app still works.
    openFull();
  }
}

void start();
