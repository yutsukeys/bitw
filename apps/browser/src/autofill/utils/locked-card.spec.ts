// Runs the real SDK (its node build), so the envelope is decrypted for real.
import { CardLinkedId, CipherType } from "@bitwarden/common/vault/enums";
import { CardView } from "@bitwarden/common/vault/models/view/card.view";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import { findCardLock } from "@bitwarden/common/vault/second-password";

import {
  LOCKED_CARD_PASSWORD,
  LOCKED_CARD_VALUES,
  createFieldView as field,
  createLockedCardCipher,
} from "../spec/locked-card-fixtures";

import {
  cardFillNeedsSecondPassword,
  cardSubtitle,
  cipherForFill,
  lockedCardEnvelope,
  revealLockedCard,
} from "./locked-card";

jest.setTimeout(30_000);

describe("locked-card", () => {
  describe("cardFillNeedsSecondPassword", () => {
    it("is true for a card with the envelope field, even a malformed one", () => {
      const cipher = createLockedCardCipher();
      expect(cardFillNeedsSecondPassword(cipher)).toBe(true);
      cipher.fields[1].value = "not json";
      expect(cardFillNeedsSecondPassword(cipher)).toBe(true);
    });

    it("is false for other ciphers and cards without the field", () => {
      const login = createLockedCardCipher();
      login.type = CipherType.Login;
      expect(cardFillNeedsSecondPassword(login)).toBe(false);
      const card = createLockedCardCipher();
      card.fields = [field("note", "plain")];
      expect(cardFillNeedsSecondPassword(card)).toBe(false);
      expect(cardFillNeedsSecondPassword(undefined)).toBe(false);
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

  describe("revealLockedCard", () => {
    it("decrypts with the right second password", () => {
      const envelope = findCardLock(createLockedCardCipher().fields)!;
      expect(revealLockedCard(envelope, LOCKED_CARD_PASSWORD)).toEqual(LOCKED_CARD_VALUES);
    });

    it("returns null for a wrong second password", () => {
      const envelope = findCardLock(createLockedCardCipher().fields)!;
      expect(revealLockedCard(envelope, "wrong-password")).toBeNull();
    });
  });

  describe("cipherForFill", () => {
    it("returns the same cipher when there is no envelope field", () => {
      const cipher = createLockedCardCipher();
      cipher.fields = [field("note", "plain")];
      expect(cipherForFill(cipher)).toBe(cipher);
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
      const copy = cipherForFill(cipher, { number: "4111111111111111", code: "123" })!;

      expect(copy).not.toBe(cipher);
      expect(copy).toBeInstanceOf(CipherView);
      expect(copy.card).toBeInstanceOf(CardView);
      expect(copy.card.number).toBe("4111111111111111");
      expect(copy.card.code).toBe("123");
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
    it("shows the brand and the last 6 digits of a locked card", () => {
      expect(cardSubtitle(createLockedCardCipher({ brand: "Visa" }))).toBe("Visa, *111111");
      expect(cardSubtitle(createLockedCardCipher())).toBe("*111111");
    });

    it("keeps the usual subtitle of other cards", () => {
      const cipher = createLockedCardCipher({ brand: "Visa" });
      cipher.fields = [];
      cipher.card.number = "4111111111111234";
      expect(cardSubtitle(cipher)).toBe("Visa, *1234");
    });
  });
});
