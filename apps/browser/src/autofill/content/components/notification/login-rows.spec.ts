import { NotificationCipherData } from "../cipher/types";

import { loginRows } from "./login-rows";

describe("loginRows", () => {
  const i18n = { typeLogin: "Login", lastEdited: "Last edited" };
  const login: NotificationCipherData = {
    id: "1",
    name: "Gate",
    login: { username: "casey" },
    type: 1,
    reprompt: 0,
    favorite: false,
    icon: { imageEnabled: false, image: null, fallbackImage: "", icon: "bwi-globe" },
    host: "app.example.com",
    edited: new Date(2026, 8, 15, 10).getTime(),
  };

  it("never leaves an empty row or repeats the primary text", () => {
    const blank = { ...login, name: " ", login: undefined as string | undefined };
    expect(loginRows([blank], i18n)[0].name).toBe(login.host);
    expect(loginRows([{ ...blank, host: undefined }], i18n)[0].name).toBe(i18n.typeLogin);
    expect(loginRows([{ ...login, name: "casey" }], i18n)[0].login).toBeUndefined();
  });

  it("adds sites only for identical labels, retaining rank and ID", () => {
    const other = { ...login, id: "2", host: "other.example.com" };
    const distinct = { ...login, id: "3", login: { username: "alex" } };
    const rows = loginRows([other, distinct, login], i18n);
    expect(rows.map(({ id, detail }) => [id, detail])).toEqual([
      ["2", other.host],
      ["3", undefined],
      ["1", login.host],
    ]);
    expect(login.detail).toBeUndefined();
  });

  it("distinguishes same-site copies edited on different days, the same day or in the same minute", () => {
    const rows = loginRows(
      [
        login,
        { ...login, id: "2", edited: new Date(2026, 8, 14).getTime() },
        { ...login, id: "3", edited: new Date(2026, 8, 15, 12).getTime() },
        { ...login, id: "4" },
      ],
      i18n,
    );
    const labels = rows.map((row) => row.detail);
    expect(new Set(labels).size).toBe(4);
    for (const label of labels) {
      expect(label).toContain(i18n.lastEdited);
    }
  });
});
