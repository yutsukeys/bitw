import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import {
  CipherViewLike,
  CipherViewLikeUtils,
} from "@bitwarden/common/vault/utils/cipher-view-like-utils";

/** The preview and live vault both identify other-site matches by the matching saved host. */
export function vaultRowLabel(cipher: CipherViewLike, i18n: I18nService, host?: string) {
  const { name, subtitle } = CipherViewLikeUtils.rowLabel(cipher, i18n, host);
  const username = CipherViewLikeUtils.getLogin(cipher) && subtitle;
  return {
    name,
    subtitle:
      host && host !== name && host !== subtitle
        ? [subtitle, host].filter(Boolean).join(" · ")
        : subtitle,
    title: username
      ? i18n.t("viewItemTitleWithField", name, username)
      : i18n.t("viewItemTitle", name),
  };
}
