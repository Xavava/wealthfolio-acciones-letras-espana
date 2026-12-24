/** A native list: simple and easy to use with the keyboard inside the add-on's frame. */
export function Choose({
  label,
  options,
  value,
  disabled,
  onChange,
}: {
  label: string;
  options: [value: string, text: string][];
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <label className="flex items-center gap-2 text-sm text-muted-foreground">
      {label}
      <select
        className="border-input bg-background flex h-9 rounded-md border px-3 py-1 text-sm disabled:opacity-50"
        disabled={disabled}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        {options.map(([id, text]) => (
          <option key={id} value={id}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
}
