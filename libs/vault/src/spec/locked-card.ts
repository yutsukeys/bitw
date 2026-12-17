import { CipherType } from "@bitwarden/common/vault/enums";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import { FieldView } from "@bitwarden/common/vault/models/view/field.view";
import { SECOND_PASSWORD_FIELD_NAME } from "@bitwarden/common/vault/second-password";

/** Only the display metadata is real. Component tests mock the password operation. */
export function lockedCard() {
  const card = new CipherView();
  card.type = CipherType.Card;
  card.fields = [
    FieldView.fromJSON({
      name: SECOND_PASSWORD_FIELD_NAME,
      value: JSON.stringify({
        v: 1,
        last6: "123456",
        kdf: { argon2id: { iterations: 3, memory: 64, parallelism: 4 } },
        salt: "0".repeat(32),
        key: "2.a|b|c",
        number: "2.a|b|c",
        code: "2.a|b|c",
      }),
    }),
  ];
  return card;
}
