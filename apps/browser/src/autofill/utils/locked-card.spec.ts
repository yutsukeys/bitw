// Runs the real SDK (its node build), so the envelope is decrypted for real.
import { CardLinkedId, CipherType } from "@bitwarden/common/vault/enums";
import { CardView } from "@bitwarden/common/vault/models/view/card.view";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";

import {
  LOCKED_CARD_VALUES,
  createFieldView as field,
  createLockedCardCipher,
} from "../spec/locked-card-fixtures";

import {
  cardFillNeedsSecondPassword,
  cardSubtitle,
  cipherForFill,
  lockedCardEnvelope,
} from "./locked-card";

jest.setTimeout(30_000);

describe("locked-card", () => {
  describe("cardFillNeedsSecondPassword", () => {
    it("is true for a card with the envelope field, even a malformed one", async () => {
      const cipher = createLockedCardCipher();
      expect(await cardFillNeedsSecondPassword(cipher)).toBe(true);
      cipher.fields[1].value = "not json";
      expect(await cardFillNeedsSecondPassword(cipher)).toBe(true);
    });

    it("defaults to locked for cards without fields", async () => {
      const login = createLockedCardCipher();
      login.type = CipherType.Login;
      expect(await cardFillNeedsSecondPassword(login)).toBe(false);
      const card = createLockedCardCipher();
      card.fields = [field("note", "plain")];
      expect(await cardFillNeedsSecondPassword(card)).toBe(true);
      expect(await cardFillNeedsSecondPassword(undefined)).toBe(false);
    });
  });

  describe("lockedCardEnvelope", () => {
    it("parses the envelope of a card only", () => {
      expect(lockedCardEnvelope(createLockedCardCipher())?.last6).toBe("111111");
      const login = createLockedCardCipher();
      login.type = CipherType.Login;
      expect(lockedCardEnvelope(login)).toBeNull();
    });
  });

  describe("cipherForFill", () => {
    it("requires an explicit plain decision on marker-free cards", () => {
      const cipher = createLockedCardCipher();
      cipher.fields = [field("note", "plain")];
      expect(cipherForFill(cipher)).toBeNull();
      expect(cipherForFill(cipher, undefined, true)).toBe(cipher);
    });

    it("refuses a locked card without unlocked values", () => {
      expect(cipherForFill(createLockedCardCipher())).toBeNull();
    });

    it("refuses a card with a malformed envelope without unlocked values", () => {
      const cipher = createLockedCardCipher();
      cipher.fields[1].value = "{}";
      expect(cipherForFill(cipher)).toBeNull();
    });

    it("fills a copy of a locked card with the unlocked values and no envelope field", () => {
      const cipher = createLockedCardCipher({ brand: "Visa" });
      const copy = cipherForFill(cipher, {
        ...LOCKED_CARD_VALUES,
        number: "4111111111111111",
        expMonth: "11",
        expYear: "2041",
      })!;

      expect(copy).not.toBe(cipher);
      expect(copy).toBeInstanceOf(CipherView);
      expect(copy.card).toBeInstanceOf(CardView);
      expect(copy.card.number).toBe("4111111111111111");
      expect(copy.card.code).toBe("123");
      expect(copy.card.expiration).toBe("11 / 2041");
      expect(copy.card.cardholderName).toBe("Jane Doe");
      expect(copy.card.subTitle).toBe("Visa, *1111");
      expect(copy.fields.map((f) => f.name)).toEqual(["note"]);
      // Linked fields read the copy's card.
      expect(copy.linkedFieldValue(CardLinkedId.Number)).toBe("4111111111111111");
      expect(copy.linkedFieldValue(CardLinkedId.Code)).toBe("123");

      // The cached cipher keeps its envelope and no plaintext.
      expect(cipher.card.number).toBeUndefined();
      expect(cipher.card.code).toBeUndefined();
      expect(cipher.fields).toHaveLength(2);
    });

    it("leaves the code empty when the card has none", () => {
      const copy = cipherForFill(createLockedCardCipher(), {
        number: "4111111111111111",
        code: null,
        expMonth: null,
        expYear: null,
      })!;
      expect(copy.card.code).toBeUndefined();
    });

    it("removes the envelope field from a cipher that is not a card", () => {
      const login = createLockedCardCipher();
      login.type = CipherType.Login;
      const copy = cipherForFill(login)!;
      expect(copy.fields.map((f) => f.name)).toEqual(["note"]);
      expect(login.fields).toHaveLength(2);
    });
  });

  describe("cardSubtitle", () => {
    it("shows the brand and the last 4 digits of a locked card", () => {
      expect(cardSubtitle(createLockedCardCipher({ brand: "Visa" }))).toBe("Visa, *1111 🔒");
      expect(cardSubtitle(createLockedCardCipher())).toBe("*1111 🔒");
    });

    it("keeps the usual subtitle of other cards", () => {
      const cipher = createLockedCardCipher({ brand: "Visa" });
      cipher.fields = [];
      cipher.card.number = "4111111111111234";
      expect(cardSubtitle(cipher)).toBe("Visa, *1234");
    });
  });
});
