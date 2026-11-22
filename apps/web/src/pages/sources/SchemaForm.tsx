// Draws the fields of a plugin's JSON Schema (see schemaForm.ts for the logic).

import { useState } from "react";
import type { Draft, FieldDraft, SchemaField } from "./schemaForm.ts";

function defaultText(field: SchemaField): string {
	const { default: value } = field;
	if (value === undefined) return "";
	if (Array.isArray(value)) {
		return value.length === 0 ? "" : `default: ${value.join(", ")}`;
	}
	return `default: ${String(value)}`;
}

export function SchemaForm({
	fields,
	draft,
	onChange,
	disabled = false,
}: {
	fields: SchemaField[];
	draft: Draft;
	onChange: (draft: Draft) => void;
	disabled?: boolean;
}) {
	const set = (key: string, value: FieldDraft) =>
		onChange({ ...draft, [key]: value });
	return (
		<>
			{fields.map((field) => (
				<Field
					key={field.key}
					field={field}
					value={draft[field.key]}
					disabled={disabled}
					onChange={(value) => set(field.key, value)}
				/>
			))}
		</>
	);
}

function Field({
	field,
	value,
	disabled,
	onChange,
}: {
	field: SchemaField;
	value: FieldDraft | undefined;
	disabled: boolean;
	onChange: (value: FieldDraft) => void;
}) {
	const hint = field.description;
	const text = typeof value === "string" ? value : "";

	if (field.kind === "multi") {
		return (
			<MultiSelect
				field={field}
				selected={Array.isArray(value) ? value : []}
				disabled={disabled}
				onChange={onChange}
			/>
		);
	}
	if (field.kind === "boolean") {
		return (
			<label className="check schema-field" title={hint}>
				<input
					type="checkbox"
					checked={value === true}
					disabled={disabled}
					onChange={(e) => onChange(e.target.checked)}
				/>
				{field.label}
			</label>
		);
	}
	if (field.kind === "enum") {
		return (
			<label className="schema-field" title={hint}>
				{field.label}
				<select
					value={text}
					disabled={disabled}
					onChange={(e) => onChange(e.target.value)}
				>
					<option value="">{defaultText(field) || "not set"}</option>
					{field.choices.map((choice) => (
						<option key={JSON.stringify(choice)} value={JSON.stringify(choice)}>
							{String(choice)}
						</option>
					))}
				</select>
			</label>
		);
	}
	if (field.kind === "json") {
		return (
			<label className="schema-field wide" title={hint}>
				{field.label} (JSON)
				<textarea
					rows={2}
					value={text}
					disabled={disabled}
					placeholder="JSON, empty for the default"
					onChange={(e) => onChange(e.target.value)}
				/>
			</label>
		);
	}
	const numeric = field.kind === "number" || field.kind === "integer";
	return (
		<label className="schema-field" title={hint}>
			{field.label}
			{field.required && <span className="required"> *</span>}
			<input
				type={numeric ? "number" : "text"}
				className={numeric ? "narrow" : "medium"}
				value={text}
				disabled={disabled}
				min={field.minimum}
				max={field.maximum}
				placeholder={
					field.kind === "tags" ? "comma-separated" : defaultText(field)
				}
				onChange={(e) => onChange(e.target.value)}
			/>
		</label>
	);
}

/** A long list of choices (Greenhouse has about 210 companies) with a filter box. */
function MultiSelect({
	field,
	selected,
	disabled,
	onChange,
}: {
	field: SchemaField;
	selected: string[];
	disabled: boolean;
	onChange: (value: string[]) => void;
}) {
	const [needle, setNeedle] = useState("");
	const all = field.choices.map(String);
	const shown = all.filter((choice) =>
		choice.toLowerCase().includes(needle.trim().toLowerCase()),
	);
	const chosen = new Set(selected);
	const toggle = (choice: string, on: boolean) =>
		onChange(
			on ? [...selected, choice] : selected.filter((item) => item !== choice),
		);
	return (
		<fieldset className="multi-select" title={field.description}>
			<legend>
				{field.label}{" "}
				<span className="muted">
					{selected.length === 0
						? `none selected means all ${all.length}`
						: `${selected.length} of ${all.length} selected`}
				</span>
			</legend>
			<div className="multi-tools">
				<input
					type="search"
					aria-label={`Filter ${field.label.toLowerCase()}`}
					placeholder={`Filter ${field.label.toLowerCase()}`}
					value={needle}
					disabled={disabled}
					onChange={(e) => setNeedle(e.target.value)}
				/>
				<button
					type="button"
					disabled={disabled || shown.length === 0}
					onClick={() => onChange([...new Set([...selected, ...shown])])}
				>
					Select shown ({shown.length})
				</button>
				<button
					type="button"
					disabled={disabled || selected.length === 0}
					onClick={() => onChange([])}
				>
					Clear
				</button>
			</div>
			<div className="multi-list">
				{shown.map((choice) => (
					<label key={choice} className="check">
						<input
							type="checkbox"
							checked={chosen.has(choice)}
							disabled={disabled}
							onChange={(e) => toggle(choice, e.target.checked)}
						/>
						{choice}
					</label>
				))}
				{shown.length === 0 && <span className="muted">No match.</span>}
			</div>
		</fieldset>
	);
}
