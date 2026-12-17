import { css } from "@emotion/css";
import { html, nothing } from "lit";

import { Theme } from "@bitwarden/common/platform/enums";

import { Globe } from "../../../content/components/icons";

export type CipherIconProps = {
  color: string;
  size: string;
  theme: Theme;
  uri?: string;
};

/**
 * @param {string} props.color contextual color override if no icon URI is available
 * @param {string} props.size valid CSS `width` value, represents the width-basis of the graphic, with height maintaining original aspect-ratio
 */
export function CipherIcon({ color, size, theme, uri }: CipherIconProps) {
  const iconClass = cipherIconStyle({ width: size });

  // Keep the type icon visible until the browser successfully decodes a favicon.
  return html`
    <span class=${iconClass} aria-hidden="true">
      ${
        uri
          ? html`<img
              alt=""
              src=${uri}
              @load=${(e: Event) => (e.currentTarget as HTMLImageElement).classList.add("loaded")}
              @error=${(e: Event) => (e.currentTarget as HTMLImageElement).classList.remove("loaded")}
            />`
          : nothing
      }
      ${Globe({ color, theme })}
    </span>
  `;
}

const cipherIconStyle = ({ width }: { width: string }) => css`
  width: ${width};
  height: ${width};
  flex: none;
  display: inline-flex;
  > img,
  > svg {
    width: 100%;
    height: 100%;
  }
  > img {
    object-fit: contain;
    border-radius: 4px;
  }
  > img:not(.loaded),
  > img.loaded + svg {
    display: none;
  }
`;
