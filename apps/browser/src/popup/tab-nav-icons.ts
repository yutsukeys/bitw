import { svg } from "@bitwarden/assets/svg";

/**
 * Bottom navigation icons for the flat popup theme: 20px line icons drawn in `currentColor`, so
 * the nav item's text colour (muted, or accent when active) colours them. The active variants add
 * a faint tint fill to the main shape; the stroke stays the same so nothing shifts on selection.
 */

export const NavVault = svg`
  <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" class="tw-stroke-current" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
    <rect x="3" y="3.5" width="18" height="15" rx="2.5"/>
    <circle cx="11" cy="11" r="3.6"/>
    <circle cx="11" cy="11" r="1" class="tw-fill-current" stroke="none"/>
    <path d="M17.6 8.6v4.8M7 18.5V21M15 18.5V21"/>
  </svg>
`;

export const NavVaultActive = svg`
  <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" class="tw-stroke-current" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
    <rect x="3" y="3.5" width="18" height="15" rx="2.5" class="tw-fill-current" fill-opacity="0.14"/>
    <circle cx="11" cy="11" r="3.6"/>
    <circle cx="11" cy="11" r="1" class="tw-fill-current" stroke="none"/>
    <path d="M17.6 8.6v4.8M7 18.5V21M15 18.5V21"/>
  </svg>
`;

export const NavGenerator = svg`
  <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" class="tw-stroke-current" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
    <path d="M20 11.5A8 8 0 0 0 6.1 6.6L4 8.7"/>
    <path d="M4 4.5v4.2h4.2"/>
    <path d="M4 12.5a8 8 0 0 0 13.9 4.9l2.1-2.1"/>
    <path d="M20 19.5v-4.2h-4.2"/>
    <circle cx="12" cy="12" r="1.6" class="tw-fill-current" stroke="none"/>
  </svg>
`;

export const NavGeneratorActive = svg`
  <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" class="tw-stroke-current" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
    <circle cx="12" cy="12" r="6.2" class="tw-fill-current" fill-opacity="0.14" stroke="none"/>
    <path d="M20 11.5A8 8 0 0 0 6.1 6.6L4 8.7"/>
    <path d="M4 4.5v4.2h4.2"/>
    <path d="M4 12.5a8 8 0 0 0 13.9 4.9l2.1-2.1"/>
    <path d="M20 19.5v-4.2h-4.2"/>
    <circle cx="12" cy="12" r="1.6" class="tw-fill-current" stroke="none"/>
  </svg>
`;

export const NavSettings = svg`
  <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" class="tw-stroke-current" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
    <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/>
    <circle cx="12" cy="12" r="3"/>
  </svg>
`;

export const NavSettingsActive = svg`
  <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" class="tw-stroke-current" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
    <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" class="tw-fill-current" fill-opacity="0.14"/>
    <circle cx="12" cy="12" r="3"/>
  </svg>
`;
