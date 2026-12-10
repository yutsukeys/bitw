import { css } from "@emotion/css";
import { html } from "lit";

import { Theme } from "@bitwarden/common/platform/enums";

import { NotificationType } from "../../../notification/abstractions/notification-bar";
import { CipherItem } from "../cipher/cipher-item";
import { NotificationCipherData } from "../cipher/types";
import { I18n } from "../common-types";
import { spacing, themes, typography } from "../constants/styles";

export type CipherItemRowProps = {
  cipher: NotificationCipherData;
  i18n: I18n;
  notificationType?: NotificationType;
  theme: Theme;
  handleAction: (e: Event) => void;
};

export function CipherItemRow({
  cipher,
  i18n,
  notificationType,
  theme,
  handleAction,
}: CipherItemRowProps) {
  return html`
    <div class=${cipherItemRowStyles({ theme })}>
      ${CipherItem({
        cipher,
        i18n,
        notificationType,
        theme,
        handleAction,
      })}
    </div>
  `;
}

const cipherItemRowStyles = ({ theme }: { theme: Theme }) => css`
  ${typography.body2}

  gap: ${spacing["2"]};
  display: flex;
  align-items: center;
  justify-content: space-between;
  background-color: ${themes[theme].background.DEFAULT};
  padding: 6px 10px 6px 14px;
  min-height: 44px;

  :not(:first-child) {
    border-top: 1px solid ${themes[theme].secondary["300"]};
  }
  box-sizing: border-box;
  overflow-x: hidden;
  white-space: nowrap;
  color: ${themes[theme].text.main};
  font-weight: 400;

  > div {
    :first-child {
      flex: 3 3 75%;
      min-width: 25%;
    }

    :not(:first-child) {
      display: flex;
      flex-direction: row;
      flex-wrap: nowrap;
      justify-content: flex-end;
      max-width: 25%;

      > button {
        max-width: min-content;
      }
    }
  }
`;
