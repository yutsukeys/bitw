import { CipherType } from "@bitwarden/common/vault/enums";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import { LoginUriView } from "@bitwarden/common/vault/models/view/login-uri.view";
import { LoginView } from "@bitwarden/common/vault/models/view/login.view";

import { PopupCipherViewLike } from "../../views/popup-cipher.view";

import {
  buildRows,
  countBy,
  filterRows,
  formatFullDate,
  formatModified,
  ManageRow,
  ManageSortDir,
  ManageSortKey,
  sortRows,
  toCipherType,
  toManageSortKey,
} from "./vault-manage-rows";

function login(id: string, name: string, opts: Partial<CipherView> = {}, username = "") {
  const view = new CipherView();
  view.id = id;
  view.name = name;
  view.type = CipherType.Login;
  view.login = new LoginView();
  view.login.username = username;
  const uri = new LoginUriView();
  uri.uri = `https://${name.toLowerCase().replace(/\s+/g, "")}.example`;
  view.login.uris = [uri];
  Object.assign(view, opts);
  return view as PopupCipherViewLike;
}

function note(id: string, name: string, opts: Partial<CipherView> = {}) {
  const view = new CipherView();
  view.id = id;
  view.name = name;
  view.type = CipherType.SecureNote;
  Object.assign(view, opts);
  return view as PopupCipherViewLike;
}

describe("vault manage rows", () => {
  const folders = new Map([
    ["f-work", "Work"],
    ["f-home", "Home"],
  ]);
  const collator = new Intl.Collator("en", { sensitivity: "base" });
  const label = (row: ManageRow) => row.typeLabelKey;

  const ciphers = [
    login("1", "beta", { folderId: "f-work", revisionDate: new Date("2026-03-01") }, "bob"),
    login("2", "Alpha", { favorite: true, revisionDate: new Date("2026-05-01") }, "alice"),
    note("3", "gamma note", { folderId: "f-gone", revisionDate: new Date("2026-01-01") }),
    login("4", "Delta", { folderId: "f-home", revisionDate: new Date("2026-04-01") }, "dan"),
  ];

  const rows = buildRows(ciphers, folders);

  it("builds display rows", () => {
    expect(rows.map((r) => [r.id, r.folderName, r.typeLabelKey, r.favorite])).toEqual([
      ["1", "Work", "typeLogin", false],
      ["2", null, "typeLogin", true],
      // an unknown folder id counts as no folder
      ["3", null, "typeNote", false],
      ["4", "Home", "typeLogin", false],
    ]);
    expect(rows[2].folderId).toBeNull();
    expect(rows[0].modified?.toISOString()).toBe("2026-03-01T00:00:00.000Z");
    expect(rows.every((r) => r.selectable)).toBe(true);
  });

  it("filters by name, username and URI, all terms required", () => {
    const ids = (query: string) =>
      filterRows(rows, { query, folderId: undefined, type: undefined }).map((r) => r.id);
    expect(ids("ALPHA")).toEqual(["2"]);
    expect(ids("dan")).toEqual(["4"]);
    expect(ids("beta.example")).toEqual(["1"]);
    expect(ids("gamma note")).toEqual(["3"]);
    expect(ids("gamma bob")).toEqual([]);
    expect(ids("  ")).toEqual(["1", "2", "3", "4"]);
  });

  it("filters by folder (null = no folder) and type", () => {
    const ids = (folderId: string | null | undefined, type?: CipherType) =>
      filterRows(rows, { query: "", folderId, type }).map((r) => r.id);
    expect(ids("f-work")).toEqual(["1"]);
    expect(ids(null)).toEqual(["2", "3"]);
    expect(ids(undefined, CipherType.SecureNote)).toEqual(["3"]);
    expect(ids(null, CipherType.Login)).toEqual(["2"]);
  });

  it("sorts by name, case-insensitively, both ways", () => {
    const asc = sortRows(rows, ManageSortKey.Name, ManageSortDir.Asc, collator, label);
    expect(asc.map((r) => r.name)).toEqual(["Alpha", "beta", "Delta", "gamma note"]);
    const desc = sortRows(rows, ManageSortKey.Name, ManageSortDir.Desc, collator, label);
    expect(desc.map((r) => r.name)).toEqual(["gamma note", "Delta", "beta", "Alpha"]);
  });

  it("sorts by modified date", () => {
    const desc = sortRows(rows, ManageSortKey.Modified, ManageSortDir.Desc, collator, label);
    expect(desc.map((r) => r.id)).toEqual(["2", "4", "1", "3"]);
  });

  it("sorts by folder with empty folders last in both directions", () => {
    const asc = sortRows(rows, ManageSortKey.Folder, ManageSortDir.Asc, collator, label);
    expect(asc.map((r) => r.folderName)).toEqual(["Home", "Work", null, null]);
    const desc = sortRows(rows, ManageSortKey.Folder, ManageSortDir.Desc, collator, label);
    expect(desc.map((r) => r.folderName)).toEqual(["Work", "Home", null, null]);
    // ties fall back to the name
    expect(asc.slice(2).map((r) => r.name)).toEqual(["Alpha", "gamma note"]);
  });

  it("sorts by details with empty details last in both directions", () => {
    const asc = sortRows(rows, ManageSortKey.Subtitle, ManageSortDir.Asc, collator, label);
    expect(asc.map((r) => r.subtitle)).toEqual(["alice", "bob", "dan", ""]);
    const desc = sortRows(rows, ManageSortKey.Subtitle, ManageSortDir.Desc, collator, label);
    expect(desc.map((r) => r.subtitle)).toEqual(["dan", "bob", "alice", ""]);
  });

  it("dates trashed items by their deletion", () => {
    const trashed = buildRows(
      [
        note("t1", "old edit", {
          revisionDate: new Date("2026-06-01"),
          deletedDate: new Date("2026-01-01"),
        }),
        note("t2", "new edit", {
          revisionDate: new Date("2026-01-01"),
          deletedDate: new Date("2026-06-01"),
        }),
      ],
      folders,
    );
    expect(trashed[0].deleted).toEqual(new Date("2026-01-01"));
    const desc = sortRows(trashed, ManageSortKey.Modified, ManageSortDir.Desc, collator, label);
    expect(desc.map((r) => r.id)).toEqual(["t2", "t1"]);
  });

  it("counts rows per key", () => {
    const perFolder = countBy(rows, (r) => r.folderId);
    expect(perFolder.get("f-work")).toBe(1);
    expect(perFolder.get(null)).toBe(2);
  });

  it("sorts by type label", () => {
    const asc = sortRows(rows, ManageSortKey.Type, ManageSortDir.Asc, collator, label);
    expect(asc.map((r) => r.id)).toEqual(["2", "1", "4", "3"]);
  });

  it("parses query param values", () => {
    expect(toCipherType("3")).toBe(CipherType.Card);
    expect(toCipherType("99")).toBeUndefined();
    expect(toCipherType(null)).toBeUndefined();
    expect(toManageSortKey("modified")).toBe(ManageSortKey.Modified);
    expect(toManageSortKey("bogus")).toBeUndefined();
  });

  it("formats the modified date relative to now", () => {
    const now = new Date(2026, 11, 9, 15, 0);
    const fmt = (d: Date | null) => formatModified(d, now, "en-US", "Yesterday");
    expect(fmt(null)).toBe("");
    expect(fmt(new Date(2026, 11, 9, 9, 5))).toBe("9:05 AM");
    expect(fmt(new Date(2026, 11, 8, 23, 0))).toBe("Yesterday");
    expect(fmt(new Date(2026, 11, 5, 12, 0))).toBe("Sat");
    expect(fmt(new Date(2026, 5, 1))).toBe("Jun 1");
    expect(fmt(new Date(2025, 5, 1))).toBe("Jun 1, 2025");
  });

  it("formats the full date like Date.toLocaleString", () => {
    const date = new Date(2026, 11, 9, 17, 55, 25);
    expect(formatFullDate(date, "en-US")).toBe(date.toLocaleString("en-US"));
    expect(formatFullDate(date, "de-DE")).toBe(date.toLocaleString("de-DE"));
    expect(formatFullDate(null, "en-US")).toBe("");
  });

  it("builds each date formatter once, however many rows ask for a label", () => {
    const now = new Date(2026, 11, 9, 15, 0);
    // A locale no other test uses, so nothing is cached for it yet.
    const locale = "fr-CA";
    const constructed = jest.spyOn(Intl, "DateTimeFormat");

    for (let i = 0; i < 500; i++) {
      formatModified(new Date(2026, 11, 9, 9, i % 60), now, locale, "Hier");
      formatModified(new Date(2026, 11, 5, 12, 0), now, locale, "Hier");
      formatModified(new Date(2026, 5, 1 + (i % 20)), now, locale, "Hier");
      formatModified(new Date(2025, 5, 1), now, locale, "Hier");
      formatFullDate(new Date(2026, 5, 1, 8, i % 60), locale);
    }

    // time, weekday, day, day with year, full: five shapes, five formatters
    expect(constructed).toHaveBeenCalledTimes(5);
    constructed.mockRestore();
  });
});
