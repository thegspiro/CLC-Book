import { useId, type ComponentProps } from "react";

interface Props extends Omit<ComponentProps<"input">, "id" | "className" | "onChange" | "value"> {
  label: string;
  hint: string;
  /** Takes the place of the hint, so that nothing moves. */
  error?: string | null;
  value: string;
  onChange: (value: string) => void;
}

export function Field({ label, hint, error, onChange, ...rest }: Props) {
  const id = useId();
  const invalid = error !== null && error !== undefined;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input
        {...rest}
        id={id}
        aria-describedby={`${id}-help`}
        aria-invalid={invalid || undefined}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
      <p id={`${id}-help`} className={invalid ? "field-error" : "quiet"}>
        {invalid ? <span role="alert">{error}</span> : hint}
      </p>
    </div>
  );
}
