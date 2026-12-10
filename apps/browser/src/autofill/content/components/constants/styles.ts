import { Theme } from "@bitwarden/common/platform/enums";

import { IconProps } from "../common-types";

// Fork: the in-page UI (save prompt, confirmation, lit inline menu) uses the popup's flat palette
// (apps/browser/src/popup/scss/flat-theme.css): white surfaces, hairline borders, one blue accent.
// The shape of these objects is unchanged, so every component keeps working with new values.
const lightTheme = {
  transparent: {
    hover: `rgb(0 0 0 / 0.03)`,
  },
  shadow: `rgba(0, 0, 0, 0.08)`,
  primary: {
    100: `#e8f0fb`,
    300: `#a9c8ef`,
    600: `#2a78d6`,
    700: `#1f63b8`,
  },
  secondary: {
    100: `#f4f4f6`,
    300: `#e3e3e7`,
    500: `#a1a1a6`,
    600: `#6b6b70`,
    700: `#4a4a4f`,
  },
  success: {
    100: `#e7f4ec`,
    600: `#2f8a4c`,
    700: `#236b3a`,
  },
  danger: {
    100: `#fbeceb`,
    600: `#c4372d`,
    700: `#9c2b23`,
  },
  warning: {
    100: `#fbf3e4`,
    600: `#b7791f`,
    700: `#8a5a14`,
  },
  info: {
    100: `#e8f0fb`,
    600: `#2a78d6`,
    700: `#1f63b8`,
  },
  art: {
    primary: `#1d1d1f`,
    accent: `#2a78d6`,
  },
  text: {
    main: `#1d1d1f`,
    muted: `#6b6b70`,
    contrast: `#ffffff`,
    alt2: `#ffffff`,
    code: `#c4372d`,
  },
  background: {
    DEFAULT: `#ffffff`,
    alt: `#ffffff`,
    alt2: `#2a78d6`,
    alt3: `#1f63b8`,
    alt4: `#1d1d1f`,
  },
  brandLogo: `#2a78d6`,
  passwordSpecial: `#c4372d`,
  passwordNumber: `#2a78d6`,
};

const darkTheme = {
  transparent: {
    hover: `rgb(255 255 255 / 0.04)`,
  },
  shadow: `rgba(0, 0, 0, 0.45)`,
  primary: {
    100: `#1d2a3b`,
    300: `#2c4a70`,
    600: `#3987e5`,
    700: `#5a9cec`,
  },
  secondary: {
    100: `#222225`,
    300: `#2e2e32`,
    500: `#66666c`,
    600: `#9a9aa0`,
    700: `#b8b8bd`,
  },
  success: {
    100: `#1b2e22`,
    600: `#4caf6e`,
    700: `#7cc896`,
  },
  danger: {
    100: `#3a1f1d`,
    600: `#e0574c`,
    700: `#ee8a82`,
  },
  warning: {
    100: `#33291a`,
    600: `#d69e2e`,
    700: `#e6bd6c`,
  },
  info: {
    100: `#1d2a3b`,
    600: `#3987e5`,
    700: `#5a9cec`,
  },
  art: {
    primary: `#e8e8ea`,
    accent: `#3987e5`,
  },
  text: {
    main: `#e8e8ea`,
    muted: `#9a9aa0`,
    contrast: `#ffffff`,
    alt2: `#ffffff`,
    code: `#ee8a82`,
  },
  background: {
    DEFAULT: `#18181a`,
    alt: `#18181a`,
    alt2: `#2e2e32`,
    alt3: `#38383c`,
    alt4: `#111113`,
  },
  brandLogo: `#3987e5`,
  passwordSpecial: `#ee8a82`,
  passwordNumber: `#5a9cec`,
};

export const themes = {
  light: lightTheme,
  dark: darkTheme,

  // For compatibility
  system: lightTheme,
};

export const spacing = {
  4: `16px`,
  3: `12px`,
  2: `8px`,
  "1.5": `6px`,
  1: `4px`,
};

export const border = {
  radius: {
    large: `8px`,
    full: `9999px`,
  },
};

export const typography = {
  body1: `
    line-height: 24px;
    font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    font-size: 16px;
  `,
  body2: `
    line-height: 20px;
    font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    font-size: 14px;
  `,
  helperMedium: `
    line-height: 16px;
    font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    font-size: 12px;
  `,
};

export const ruleNames = {
  fill: "fill",
  stroke: "stroke",
} as const;

type RuleName = (typeof ruleNames)[keyof typeof ruleNames];

/*
 * `color` is an intentionally generic name here, since either fill or stroke may apply, due to
 * inconsistent SVG construction. This consequently precludes dynamic multi-colored icons here.
 */
export const buildIconColorRule = (color: string, rule: RuleName = ruleNames.fill) => `
  ${rule}: ${color};
`;

export const resolveIconColor = ({ color, disabled, theme }: IconProps) =>
  disabled ? themes[theme].secondary["300"] : color || themes[theme].text.main;

export const animations = {
  spin: `
    0% {
      transform: rotate(0deg);
    }
    100% {
      transform: rotate(359deg);
    }
  `,
};

export function scrollbarStyles(theme: Theme, color?: { thumb?: string; track?: string }) {
  const thumbColor = color?.thumb || themes[theme].secondary["500"];
  const trackColor = color?.track || themes[theme].background.alt;

  return {
    /* FireFox & Chrome support */
    default: `
      scrollbar-color: ${thumbColor} ${trackColor};
    `,
    /* Safari Support */
    safari: `
      ::-webkit-scrollbar {
        overflow: auto;
      }
      ::-webkit-scrollbar-thumb {
        border-width: 4px;
        border-style: solid;
        border-radius: 0.5rem;
        border-color: transparent;
        background-clip: content-box;
        background-color: ${thumbColor};
      }
      ::-webkit-scrollbar-track {
        ${trackColor};
      }
      ::-webkit-scrollbar-thumb:hover {
        ${themes[theme].secondary["600"]};
      }
    `,
  };
}
