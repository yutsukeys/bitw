import { css } from "@emotion/css";
import { html, nothing } from "lit";

import { Theme } from "@bitwarden/common/platform/enums";

import { ActionButton } from "../../../content/components/buttons/action-button";
import { spacing } from "../../../content/components/constants/styles";
import { Option } from "../common-types";
import { optionSelectionTagName } from "../option-selection/option-selection";

export type ButtonRowProps = {
  theme: Theme;
  primaryButton: {
    text: string;
    isLoading?: boolean;
    handlePrimaryButtonClick: (args: any) => void;
  };
  /** Optional quiet button left of the primary one. */
  secondaryButton?: {
    text: string;
    handleClick: (e: Event) => void;
  };
  selectButtons?: {
    id: string;
    label?: string;
    options: Option[];
    handleSelectionUpdate?: (args: any) => void;
    selectedSignal?: { set: (value: any) => void };
  }[];
};

export function ButtonRow({
  theme,
  primaryButton,
  secondaryButton,
  selectButtons,
}: ButtonRowProps) {
  return html`
    <div class=${buttonRowStyles}>
      <div class=${optionSelectionsStyles}>
        ${selectButtons?.map(
          ({ id, label, options, handleSelectionUpdate, selectedSignal }) =>
            html`
              <option-selection
                key=${id}
                theme=${theme}
                .id=${id}
                .label=${label}
                .options=${options}
                .handleSelectionUpdate=${handleSelectionUpdate}
                .selectedSignal=${selectedSignal}
              ></option-selection>
            ` || nothing,
        )}
      </div>
      <div class=${buttonsStyles}>
        ${
          secondaryButton
            ? ActionButton({
                handleClick: secondaryButton.handleClick,
                buttonText: secondaryButton.text,
                fullWidth: false,
                theme,
                variant: "secondary",
              })
            : nothing
        }
        ${ActionButton({
          handleClick: primaryButton.handlePrimaryButtonClick,
          buttonText: primaryButton.text,
          isLoading: primaryButton.isLoading,
          fullWidth: false,
          theme,
        })}
      </div>
    </div>
  `;
}

const buttonRowStyles = css`
  gap: ${spacing[2]};
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  white-space: nowrap;
`;

const buttonsStyles = css`
  gap: ${spacing[2]};
  display: flex;
  flex: none;
  align-items: center;

  gap: 4px;

  > button:last-child {
    min-width: 64px;
  }
`;

const optionSelectionsStyles = css`
  gap: ${spacing["2"]};
  display: flex;
  flex: 1 1 auto;
  align-items: center;
  min-width: 0;
  overflow: hidden;

  > ${optionSelectionTagName} {
    /* assumes two option selections */
    max-width: calc(50% - ${spacing["1.5"]});
    min-width: 0;
  }
`;
