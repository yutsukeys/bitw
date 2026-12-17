import { CipherType, FieldType } from "@bitwarden/common/vault/enums";
import { CardView } from "@bitwarden/common/vault/models/view/card.view";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import { FieldView } from "@bitwarden/common/vault/models/view/field.view";
import { SECOND_PASSWORD_FIELD_NAME } from "@bitwarden/common/vault/second-password";

/** The second password of {@link LOCKED_CARD_ENVELOPE}. Test data only. */
export const LOCKED_CARD_PASSWORD = "fixed-vector-pw";
/** What {@link LOCKED_CARD_ENVELOPE} decrypts to. */
export const LOCKED_CARD_VALUES = Object.freeze({ number: "4111 1111 1111 1111", code: "123" });
/** The envelope module's checked-in fixed vector, so these tests decrypt a real envelope. */
export const LOCKED_CARD_ENVELOPE =
  '{"v":1,"last6":"111111","kdf":{"argon2id":{"iterations":3,"memory":64,"parallelism":4}},' +
  '"salt":"a40ba74d5b2d6ebfbe3c8782de5486af",' +
  '"key":"2.e4+bFszriVU/G4Nr4RWwcQ==|5Kw50cNcLwPQ+YfSLv9VnorSSQ85cUWkh4/O1GesMA4b6AHeIZ2wyePN88GYXx9OtILQvMEKiGVUOAj6nwK0nQPxe2JUehaXcsO4vt+zVJo=|YINrzB9dW88COuwKxdriVr6IscNr83yj5TCZnNghMDw=",' +
  '"number":"2.PBhZxMxFl3AGRD0V6PQ0rQ==|xaPoHCxUk8Jw6zgljJfv7KbJlvWoRvjU7v3wOP9REYE=|Gj972SmlM0LirzDUujVkAVIIvPuM9Clg25c0jlk5cvQ=",' +
  '"code":"2.X5HLRs9rdOjAfwyhDRYsQw==|aZZSogEpV1bspbBy1QdEgg==|Ppb8B9G2fSNL9oLwV3JV7hDj4pkfVXnSZE4Kldgjz/U="}';

export function createFieldView(
  name: string,
  value: string,
  type: FieldType = FieldType.Text,
): FieldView {
  const field = new FieldView();
  field.name = name;
  field.value = value;
  field.type = type;
  return field;
}

/**
 * A real card CipherView locked with {@link LOCKED_CARD_ENVELOPE}: number and code empty, the
 * envelope in a custom field next to an ordinary one.
 */
export function createLockedCardCipher(
  overrides: { id?: string; brand?: string } = {},
): CipherView {
  const cipher = new CipherView();
  cipher.id = overrides.id ?? "locked-card-id";
  cipher.name = "Locked card";
  cipher.type = CipherType.Card;
  cipher.card = new CardView();
  cipher.card.brand = overrides.brand;
  cipher.card.cardholderName = "Jane Doe";
  cipher.card.expMonth = "1";
  cipher.card.expYear = "2030";
  cipher.fields = [
    createFieldView("note", "plain"),
    createFieldView(SECOND_PASSWORD_FIELD_NAME, LOCKED_CARD_ENVELOPE),
  ];
  return cipher;
}
