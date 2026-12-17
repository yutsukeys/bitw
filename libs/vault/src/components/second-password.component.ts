import { ChangeDetectionStrategy, Component, inject, signal } from "@angular/core";
import { FormBuilder, ReactiveFormsModule, Validators } from "@angular/forms";

import { JslibModule } from "@bitwarden/angular/jslib.module";
import { CardSecrets, SECOND_PASSWORD_MIN_LENGTH } from "@bitwarden/common/vault/second-password";
import {
  AsyncActionsModule,
  ButtonModule,
  CheckboxModule,
  DIALOG_DATA,
  DialogModule,
  DialogRef,
  FormFieldModule,
  IconButtonModule,
} from "@bitwarden/components";

export type SecondPasswordMode = "enter" | "retry" | "set" | "undo";
export type CardSelection = { id: string; name: string; locked: boolean };
export type SecondPasswordChange = { current: string; password: string; selected: string[] };

@Component({
  selector: "vault-second-password",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    JslibModule,
    AsyncActionsModule,
    ButtonModule,
    CheckboxModule,
    DialogModule,
    FormFieldModule,
    IconButtonModule,
    ReactiveFormsModule,
  ],
  templateUrl: "second-password.component.html",
})
export class SecondPasswordComponent {
  private readonly dialog = inject<DialogRef<string | SecondPasswordChange | boolean>>(DialogRef);
  private readonly data = inject<
    SecondPasswordMode | { cards: CardSelection[] } | { values: CardSecrets; stale?: boolean }
  >(DIALOG_DATA);
  protected readonly stale =
    typeof this.data === "object" && "stale" in this.data && this.data.stale;
  protected readonly preview =
    typeof this.data === "object" && "values" in this.data ? this.data.values : null;
  protected readonly cards =
    typeof this.data === "object" && "cards" in this.data ? this.data.cards : [];
  protected readonly mode =
    typeof this.data === "string" ? this.data : this.preview ? "confirm" : "change";
  protected readonly selections = inject(FormBuilder).nonNullable.array(
    this.cards.map((card) => card.locked),
  );
  protected readonly undo = this.mode === "undo";
  protected readonly changing = this.mode === "change";
  protected readonly needsConfirmation = this.changing || this.mode === "set";
  protected readonly minimum = SECOND_PASSWORD_MIN_LENGTH;
  protected readonly mismatch = signal(false);
  protected readonly form = inject(FormBuilder).nonNullable.group({
    current: ["", this.changing || this.undo ? Validators.required : null],
    password: [
      "",
      this.preview
        ? null
        : this.needsConfirmation
          ? [Validators.required, Validators.minLength(this.minimum)]
          : Validators.required,
    ],
    confirm: ["", this.needsConfirmation ? Validators.required : null],
  });

  protected readonly submit = async () => {
    if (this.preview) {
      await this.dialog.close(true);
      return;
    }
    const selected = this.cards
      .filter((_, i) => this.selections.at(i).value)
      .map((card) => card.id);
    if (this.form.invalid || (this.changing && selected.length === 0)) {
      return;
    }
    const { current, password, confirm } = this.form.getRawValue();
    if (this.needsConfirmation && password !== confirm) {
      this.mismatch.set(true);
      return;
    }
    this.form.reset();
    await this.dialog.close(
      this.changing || this.undo ? { current, password, selected } : password,
    );
  };
}
