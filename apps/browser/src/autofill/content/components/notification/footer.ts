import { css } from "@emotion/css";
import { html, nothing } from "lit";

import { Theme } from "@bitwarden/common/platform/enums";

import {
  NotificationType,
  NotificationTypes,
} from "../../../notification/abstractions/notification-bar";
import { OrgView, I18n, CollectionView } from "../common-types";
import { spacing } from "../constants/styles";

import { NotificationButtonRow } from "./button-row";

export type NotificationFooterProps = {
  collections?: CollectionView[];
  i18n: I18n;
  isLoading?: boolean;
  notificationType?: NotificationType;
  organizations?: OrgView[];
  personalVaultIsAllowed: boolean;
  theme: Theme;
  handleSaveAction: (e: Event) => void;
  /** "Never" for this site; offered on the save prompt only. */
  handleNeverAction?: (e: Event) => void;
};

export function NotificationFooter({
  collections,
  i18n,
  isLoading,
  notificationType,
  organizations,
  personalVaultIsAllowed,
  theme,
  handleSaveAction,
  handleNeverAction,
}: NotificationFooterProps) {
  const isChangeNotification = notificationType === NotificationTypes.Change;
  const isUnlockNotification = notificationType === NotificationTypes.Unlock;

  let primaryButtonText = i18n.saveAction;

  if (isUnlockNotification) {
    primaryButtonText = i18n.notificationUnlock;
  }

  return html`
    <div class=${notificationFooterStyles({ isChangeNotification })}>
      ${
        !isChangeNotification
          ? NotificationButtonRow({
              collections,
              organizations,
              i18n,
              primaryButton: {
                handlePrimaryButtonClick: handleSaveAction,
                isLoading,
                text: primaryButtonText,
              },
              secondaryButton:
                !isUnlockNotification && handleNeverAction
                  ? { text: i18n.never, handleClick: handleNeverAction }
                  : undefined,
              personalVaultIsAllowed,
              theme,
            })
          : nothing
      }
    </div>
  `;
}

const notificationFooterStyles = ({
  isChangeNotification,
}: {
  isChangeNotification: boolean;
}) => css`
  display: flex;
  padding: ${isChangeNotification ? `0 ${spacing[1]}` : `10px 12px 12px 14px`};
`;
