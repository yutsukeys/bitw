import { inject, Pipe, PipeTransform } from "@angular/core";

import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import {
  CipherViewLike,
  CipherViewLikeUtils,
} from "@bitwarden/common/vault/utils/cipher-view-like-utils";

@Pipe({ name: "cipherLabel" })
export class CipherLabelPipe implements PipeTransform {
  private readonly i18n = inject(I18nService);

  transform(cipher: CipherViewLike) {
    return CipherViewLikeUtils.rowLabel(cipher, this.i18n);
  }
}
