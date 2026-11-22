/** An on/off switch: a button with the switch role, named by `label`. */
export function Switch({
	on,
	label,
	onChange,
	disabled = false,
}: {
	on: boolean;
	label: string;
	onChange: (on: boolean) => void;
	disabled?: boolean;
}) {
	return (
		<button
			type="button"
			role="switch"
			aria-checked={on}
			aria-label={label}
			title={label}
			className={on ? "switch on" : "switch"}
			disabled={disabled}
			onClick={() => onChange(!on)}
		/>
	);
}
