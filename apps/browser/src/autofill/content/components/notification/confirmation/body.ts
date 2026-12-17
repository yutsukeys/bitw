import createEmotion from "@emotion/css/create-instance";
import { html, nothing } from "lit";

import { Theme } from "@bitwarden/common/platform/enums";

import { BadgeButton } from "../../buttons/badge-button";
import { spacing, themes, typography } from "../../constants/styles";
import { Warning } from "../../illustrations";

import { NotificationConfirmationMessage } from "./message";

export const componentClassPrefix = "notification-confirmation-body";

const { css } = createEmotion({
  key: componentClassPrefix,
});

export type NotificationConfirmationBodyProps = {
  buttonAria: string;
  buttonText: string;
  confirmationMessage: string;
  error?: string;
  itemName?: string;
  messageDetails?: string;
  theme: Theme;
  handleOpenVault: (e: Event) => void;
};

export function NotificationConfirmationBody({
  buttonAria,
  buttonText,
  confirmationMessage,
  error,
  itemName,
  messageDetails,
  theme,
  handleOpenVault,
}: NotificationConfirmationBodyProps) {
  if (!error && itemName) {
    return html`
      <div class=${notificationConfirmationBodyStyles({ theme })}>
        <span title=${itemName} class=${itemNameStyles}>${itemName}</span>
        ${BadgeButton({ buttonAction: handleOpenVault, buttonText, buttonAria, itemName, theme })}
      </div>
      ${messageDetails ? html`<div class=${taskStyles(theme)}>${messageDetails}</div>` : nothing}
    `;
  }

  return html`
    <div class=${notificationConfirmationBodyStyles({ theme })}>
      ${error ? Warning() : nothing}
      ${NotificationConfirmationMessage({
        buttonAria,
        buttonText,
        message: confirmationMessage,
        messageDetails,
        theme,
        handleClick: handleOpenVault,
      })}
    </div>
  `;
}

const itemNameStyles = css`
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
`;

const taskStyles = (theme: Theme) => css`
  ${typography.body2}
  color: ${themes[theme].text.muted};
  padding: 0 12px 10px;
  overflow-wrap: anywhere;
`;
const notificationConfirmationBodyStyles = ({ theme }: { theme: Theme }) => css`
  ${typography.body2}
  gap: ${spacing[2]};
  display: flex;
  align-items: center;
  justify-content: flex-start;
  background-color: ${themes[theme].background.alt};
  border-top: 1px solid ${themes[theme].secondary["300"]};
  padding: 8px 12px;
  > svg {
    flex: none;
    width: 20px;
    height: 20px;
  }
  > button {
    max-width: 40%;
  }
`;
