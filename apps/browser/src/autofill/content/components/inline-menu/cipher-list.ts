import { css } from "@emotion/css";
import { html, nothing } from "lit";

import { Theme } from "@bitwarden/common/platform/enums";

import { InlineMenuCipherData } from "../../../background/abstractions/overlay.background";
import { scrollbarStyles, spacing, themes } from "../constants/styles";

import { InlineMenuAction, InlineMenuActionProps } from "./action";
import { InlineMenuCipherItem, InlineMenuCipherItemProps } from "./cipher-item";
import { InlineMenuContainer } from "./container";

export type InlineMenuCipherListNewItem = Pick<
  InlineMenuActionProps,
  "actionText" | "i18n" | "handleAction" | "handleKeyUp" | "icon" | "actionDataTestId"
>;

export type InlineMenuCipherListProps = Omit<
  InlineMenuCipherItemProps,
  "cipher" | "bordered" | "showTotpUsername" | "handleFillCipher" | "handleViewCipher"
> & {
  ciphers: InlineMenuCipherData[];
  handleFillCipher: (cipher: InlineMenuCipherData, e: Event) => void;
  handleViewCipher: (cipher: InlineMenuCipherData, e: Event) => void;
  newItem?: InlineMenuCipherListNewItem;
};

export function InlineMenuCipherList({
  ciphers,
  theme,
  handleFillCipher,
  handleViewCipher,
  newItem,
  ...itemProps
}: InlineMenuCipherListProps) {
  const showTotpUsername =
    ciphers.filter((cipher) => cipher.login?.totpField && cipher.login?.totp).length > 1;

  return InlineMenuContainer({
    theme,
    dataTestId: "inline-menu-cipher-list",
    children: html`
      <div role="list" data-cipher-list-scroll class=${cipherListStyles(theme)}>
        ${ciphers.map((cipher, index) =>
          InlineMenuCipherItem({
            ...itemProps,
            theme,
            cipher,
            bordered: index < ciphers.length - 1,
            showTotpUsername,
            handleFillCipher: (e) => handleFillCipher(cipher, e),
            handleViewCipher: (e) => handleViewCipher(cipher, e),
          }),
        )}
      </div>
      ${
        newItem
          ? InlineMenuAction({
              ...newItem,
              theme,
              borderedTop: true,
            })
          : nothing
      }
    `,
  });
}

const cipherListStyles = (theme: Theme) => {
  const scrollbars = scrollbarStyles(theme);

  return css`
    box-sizing: border-box;
    max-height: calc(${spacing["4"]} * 11 + ${spacing["1"]});
    overflow-x: hidden;
    overflow-y: auto;
    background-color: ${themes[theme].background.DEFAULT};

    ${scrollbars.default}
    ${scrollbars.safari}
  `;
};
