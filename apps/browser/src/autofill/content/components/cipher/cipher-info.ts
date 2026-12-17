import { css } from "@emotion/css";
import { html, nothing } from "lit";

import { Theme } from "@bitwarden/common/platform/enums";

import { themes, typography } from "../../../content/components/constants/styles";

import { CipherInfoIndicatorIcons } from "./cipher-indicator-icons";
import { NotificationCipherData } from "./types";

export type CipherInfoProps = { cipher: NotificationCipherData; theme: Theme };

export function CipherInfo({ cipher, theme }: CipherInfoProps) {
  const { name, login, organizationCategories, detail } = cipher;
  const hasIndicatorIcons = organizationCategories?.length;
  const username = login?.username;
  // The username leads: it names the account being saved or updated; the item name follows.
  const primary = username || name;
  const secondary = username ? name : undefined;

  return html`
    <div>
      <span title=${primary} class=${cipherInfoPrimaryTextStyles(theme)}>
        ${[
          primary,
          hasIndicatorIcons
            ? CipherInfoIndicatorIcons({
                theme,
                organizationCategories,
              })
            : nothing,
        ]}
      </span>
      ${
        secondary || detail
          ? html`<span
              title=${[secondary, detail].filter(Boolean).join(" · ")}
              class=${cipherInfoSecondaryTextStyles(theme)}
            >
              ${secondary ? html`<bdi>${secondary}</bdi>` : nothing}
              ${secondary && detail ? " · " : nothing}
              ${detail ? html`<bdi>${detail}</bdi>` : nothing}
            </span>`
          : nothing
      }
    </div>
  `;
}

const cipherInfoPrimaryTextStyles = (theme: Theme) => css`
  ${typography.body2}

  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  color: ${themes[theme].text.main};
  font-weight: 500;
`;

const cipherInfoSecondaryTextStyles = (theme: Theme) => css`
  ${typography.helperMedium}

  display: flex;
  gap: 4px;
  > bdi {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  > bdi:last-child {
    flex-shrink: 0;
    max-width: 100%;
  }
  > bdi + bdi {
    max-width: 78%;
  }
  color: ${themes[theme].text.muted};
  font-weight: 400;
`;
