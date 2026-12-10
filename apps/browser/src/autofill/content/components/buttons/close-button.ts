import { css } from "@emotion/css";
import { html } from "lit";

import { Theme } from "@bitwarden/common/platform/enums";

import { I18n } from "../common-types";
import { themes } from "../constants/styles";
import { Close as CloseIcon } from "../icons";

export type CloseButtonProps = {
  i18n: I18n;
  handleCloseNotification: (e: Event) => void;
  theme: Theme;
};

export function CloseButton({ handleCloseNotification, i18n, theme }: CloseButtonProps) {
  return html`
    <button
      type="button"
      aria-label=${i18n.close}
      class=${closeButtonStyles(theme)}
      @click=${handleCloseNotification}
    >
      ${CloseIcon({ theme, color: themes[theme].text.muted })}
    </button>
  `;
}

const closeButtonStyles = (theme: Theme) => css`
  flex: none;
  margin-left: auto;
  border: 0;
  border-radius: 6px;
  background-color: transparent;
  cursor: pointer;
  width: 28px;
  height: 28px;
  padding: 0;

  :hover {
    background-color: ${themes[theme].secondary["100"]};
  }

  :focus-visible {
    outline: 2px solid ${themes[theme].primary["600"]};
    outline-offset: -2px;
  }

  > svg {
    width: 12px;
    height: 12px;
    vertical-align: middle;
  }
`;
