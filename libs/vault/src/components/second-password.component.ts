import { ChangeDetectionStrategy, Component, inject, signal } from "@angular/core";
import { FormBuilder, ReactiveFormsModule, Validators } from "@angular/forms";

import { JslibModule } from "@bitwarden/angular/jslib.module";
import { SECOND_PASSWORD_MIN_LENGTH } from "@bitwarden/common/vault/second-password";
import {
  AsyncActionsModule,
  ButtonModule,
  DIALOG_DATA,
  DialogModule,
  DialogRef,
  FormFieldModule,
  IconButtonModule,
} from "@bitwarden/components";

export type SecondPasswordMode = "enter" | "retry" | "set";

@Component({
  selector: "vault-second-password",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    JslibModule,
    AsyncActionsModule,
    ButtonModule,
    DialogModule,
    FormFieldModule,
    IconButtonModule,
    ReactiveFormsModule,
  ],
  templateUrl: "second-password.component.html",
})
export class SecondPasswordComponent {
  private readonly dialog = inject<DialogRef<string>>(DialogRef);
  protected readonly mode = inject<SecondPasswordMode>(DIALOG_DATA);
  protected readonly minimum = SECOND_PASSWORD_MIN_LENGTH;
  protected readonly mismatch = signal(false);
  protected readonly form = inject(FormBuilder).nonNullable.group({
    password: [
      "",
      this.mode === "set"
        ? [Validators.required, Validators.minLength(this.minimum)]
        : Validators.required,
    ],
    confirm: ["", this.mode === "set" ? Validators.required : null],
  });

  protected readonly submit = async () => {
    if (this.form.invalid) {
      return;
    }
    const { password, confirm } = this.form.getRawValue();
    if (this.mode === "set" && password !== confirm) {
      this.mismatch.set(true);
      return;
    }
    this.form.reset();
    await this.dialog.close(password);
  };
}
