import { css } from "@emotion/css";
import { html } from "lit";

import { Theme } from "@bitwarden/common/platform/enums";

import { EventSecurity } from "../../../utils/event-security";
import { themes, typography } from "../constants/styles";

export type BadgeButtonProps = {
  buttonAction: (e: Event) => void;
  buttonText: string;
  buttonAria?: string;
  itemName: string;
  disabled?: boolean;
  theme: Theme;
  username?: string;
};

export function BadgeButton({
  buttonAction,
  buttonText,
  buttonAria,
  disabled = false,
  itemName,
  theme,
  username,
}: BadgeButtonProps) {
  const handleButtonClick = (event: Event) => {
    if (EventSecurity.isEventTrusted(event) && !disabled) {
      buttonAction(event);
    }
  };

  return html`
    <button
      type="button"
      title=${buttonText}
      aria-label=${buttonAria || [buttonText, itemName, username].filter(Boolean).join(" ")}
      class=${badgeButtonStyles({ disabled, theme })}
      @click=${handleButtonClick}
    >
      ${buttonText}
    </button>
  `;
}

const badgeButtonStyles = ({ disabled, theme }: { disabled: boolean; theme: Theme }) => css`
  ${typography.helperMedium}
  user-select: none;
  height: 28px;
  border-radius: 6px;
  padding: 0 10px;
  overflow: hidden;
  text-align: center;
  text-overflow: ellipsis;
  font-weight: 600;
  ${
    disabled
      ? `
    border: 1px solid ${themes[theme].secondary["300"]};
    background-color: ${themes[theme].secondary["100"]};
    color: ${themes[theme].text.muted};
  `
      : `
    border: 1px solid ${themes[theme].secondary["300"]};
    background-color: ${themes[theme].background.DEFAULT};
    cursor: pointer;
    color: ${themes[theme].primary["700"]};
    :hover {
      border-color: ${themes[theme].primary["600"]};
      background-color: ${themes[theme].primary["100"]};
    }
    :focus-visible {
      outline: 2px solid ${themes[theme].primary["600"]};
      outline-offset: 1px;
    }
  `
  }
`;
