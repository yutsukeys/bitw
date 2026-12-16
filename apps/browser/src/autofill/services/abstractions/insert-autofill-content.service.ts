import AutofillScript from "../../models/autofill-script";

export type FilledPassword = { element: HTMLInputElement; value: string };

interface InsertAutofillContentService {
  fillForm(
    fillScript: AutofillScript,
    showAnimations?: boolean,
  ): Promise<FilledPassword | undefined>;
}

export { InsertAutofillContentService };
