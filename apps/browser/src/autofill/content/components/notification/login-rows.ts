import { NotificationCipherData } from "../cipher/types";
import { I18n } from "../common-types";

type Row = NotificationCipherData;

/** Recheck the actual labels after each pass so two groups cannot end up with the same date. */
function duplicates(rows: Row[]): Row[][] {
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const key = JSON.stringify([row.name, row.login?.username, row.detail]);
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  return Array.from(groups.values()).filter((group) => group.length > 1);
}

/** Add context only when needed, keeping the original IDs and match order. */
export function loginRows(ciphers: Row[], i18n: I18n): Row[] {
  const rows: Row[] = ciphers.map((cipher) => {
    const username = cipher.login?.username?.trim();
    const name = cipher.name?.trim() || cipher.host || username || i18n.typeLogin;
    return { ...cipher, name, login: username && username !== name ? { username } : undefined };
  });

  let matches = duplicates(rows);
  for (const group of matches) {
    for (const row of group) {
      if (row.host && row.host !== row.name && row.host !== row.login?.username) {
        row.detail = row.host;
      }
    }
  }

  const formats: Intl.DateTimeFormatOptions[] = [
    { dateStyle: "medium" },
    { dateStyle: "short", timeStyle: "short" },
  ];
  for (const format of formats) {
    matches = duplicates(matches.flat());
    if (!matches.length) {
      return rows;
    }
    const formatter = new Intl.DateTimeFormat(undefined, format);
    for (const row of matches.flat()) {
      if (Number.isFinite(row.edited)) {
        row.detail = `${i18n.lastEdited} ${formatter.format(row.edited)}`;
      }
    }
  }

  // Imported copies can share even the edit time.
  for (const copies of duplicates(matches.flat())) {
    copies.forEach((row, index) => {
      row.detail = [`#${index + 1}`, row.detail].filter(Boolean).join(" · ");
    });
  }
  return rows;
}
