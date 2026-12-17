import createEmotion from "@emotion/css/create-instance";
import { html } from "lit";

import { Theme, ThemeTypes } from "@bitwarden/common/platform/enums";

import { NotificationType } from "../../../notification/abstractions/notification-bar";
import { NotificationCipherData } from "../cipher/types";
import { I18n } from "../common-types";
import { scrollbarStyles, themes, typography } from "../constants/styles";
import { CipherItemRow } from "../rows/cipher-item-row";

import { loginRows } from "./login-rows";

export const componentClassPrefix = "notification-body";

const { css } = createEmotion({
  key: componentClassPrefix,
});

export type NotificationBodyProps = {
  ciphers?: NotificationCipherData[];
  i18n: I18n;
  notificationType?: NotificationType;
  theme: Theme;
  handleEditOrUpdateAction: (e: Event) => void;
};

export function NotificationBody({
  ciphers = [],
  i18n,
  notificationType,
  theme = ThemeTypes.Light,
  handleEditOrUpdateAction,
}: NotificationBodyProps) {
  return html`
    <div class=${notificationBodyStyles(theme)}>
      ${loginRows(ciphers, i18n).map((cipher) =>
        CipherItemRow({
          cipher,
          theme,
          i18n,
          notificationType,
          handleAction: handleEditOrUpdateAction,
        }),
      )}
    </div>
  `;
}

const notificationBodyStyles = (theme: Theme) => css`
  ${typography.body2}

  /* Keep six whole rows visible within the notification iframe. */
  --login-row-height: 48px;
  background-color: ${themes[theme].background.DEFAULT};
  max-height: calc(6 * var(--login-row-height));
  overflow-x: hidden;
  overflow-y: auto;
  white-space: nowrap;
  color: ${themes[theme].text.main};
  font-weight: 400;

  overscroll-behavior: contain;
  scrollbar-width: thin;
  ${scrollbarStyles(theme).default}
`;
