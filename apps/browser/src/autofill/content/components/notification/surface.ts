import { Theme } from "@bitwarden/common/platform/enums";

import { themes } from "../constants/styles";

/**
 * The card every notification (save, update, saved, at-risk) sits on: one flat surface with a
 * hairline border and a soft shadow, matching the popup's flat theme. The notification iframe is
 * 430px wide and transparent; the card keeps clear of its edges so the shadow is not clipped.
 */
export const notificationSurfaceStyles = (theme: Theme) => `
  position: absolute;
  top: 8px;
  right: 16px;
  box-sizing: border-box;
  width: 360px;
  max-width: calc(100% - 24px);
  overflow: hidden;
  border: 1px solid ${themes[theme].secondary["300"]};
  border-radius: 6px;
  background-color: ${themes[theme].background.DEFAULT};
  box-shadow:
    0 6px 24px ${theme === "dark" ? "rgba(0, 0, 0, 0.45)" : "rgba(0, 0, 0, 0.08)"},
    0 1px 2px ${theme === "dark" ? "rgba(0, 0, 0, 0.3)" : "rgba(0, 0, 0, 0.04)"};
  color: ${themes[theme].text.main};
  font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
`;
