import { contract, effectOf, listProcedures } from "@exporter/contract";
import { type FormEvent, type ReactNode, useState } from "react";
import { callByPath, describeError, errorBodyOf } from "./client.ts";
import {
	type Field,
	type FormValues,
	fieldsOf,
	inputOf,
	placeholderOf,
} from "./fields.ts";

const COSTLY_WARNING =
	"This may bill provider records against the monthly ceiling.";

/** Each operation with its form fields, or why the page cannot show them. */
const operations = listProcedures(contract).map(({ path, name, procedure }) => {
	const route = procedure["~orpc"].route;
	let fields: Field[] | null = null;
	try {
		fields = fieldsOf(procedure["~orpc"].inputSchema);
	} catch {
		fields = null;
	}
	return {
		path,
		name,
		summary: route.summary ?? "",
		method: route.method ?? "POST",
		routePath: `/api${route.path ?? `/${path.join("/")}`}`,
		effect: effectOf(procedure) ?? "costly",
		fields,
	};
});

type Operation = (typeof operations)[number];

type Result =
	| { kind: "ok"; text: string; ms: number }
	| {
			kind: "error";
			code: string | null;
			text: string;
			ms: number | null;
	  };

export function Operations() {
	return (
		<section className="panel">
			<div className="panel-head">
				<h2>Operations</h2>
				<span className="muted">{operations.length} in the contract</span>
			</div>
			<ul className="ops">
				{operations.map((op) => (
					<OperationItem key={op.name} op={op} />
				))}
			</ul>
		</section>
	);
}

function OperationItem({ op }: { op: Operation }) {
	const fields = op.fields;
	const [open, setOpen] = useState(false);
	const [values, setValues] = useState<FormValues>({});
	const [cleared, setCleared] = useState<Record<string, boolean>>({});
	const [touched, setTouched] = useState<Record<string, boolean>>({});
	const [confirming, setConfirming] = useState<Record<string, unknown> | null>(
		null,
	);
	const [running, setRunning] = useState(false);
	const [result, setResult] = useState<Result | null>(null);
	const formId = `form-${op.name}`;

	async function send(input: Record<string, unknown>) {
		setConfirming(null);
		setRunning(true);
		const started = performance.now();
		const ms = () => Math.round(performance.now() - started);
		try {
			const output = await callByPath(op.path, input);
			setResult({
				kind: "ok",
				text: JSON.stringify(output, null, 2),
				ms: ms(),
			});
		} catch (error) {
			const body = errorBodyOf(error);
			setResult({
				kind: "error",
				code: body?.code ?? null,
				text: body ? JSON.stringify(body, null, 2) : describeError(error),
				ms: ms(),
			});
		}
		setRunning(false);
	}

	function submit(event?: FormEvent) {
		event?.preventDefault();
		if (fields === null || running) {
			return;
		}
		let input: Record<string, unknown>;
		try {
			input = inputOf(fields, values, cleared, touched);
		} catch (error) {
			setResult({
				kind: "error",
				code: null,
				text: describeError(error),
				ms: null,
			});
			return;
		}
		void send(input);
	}

	const hasFields = fields !== null && fields.length > 0;

	return (
		<li>
			<div className="op-row">
				<code className="op-name">{op.name}</code>
				<span className={`badge badge-${op.effect}`}>{op.effect}</span>
				<span className="op-summary">{op.summary}</span>
				<code className="muted">
					{op.method} {op.routePath}
				</code>
				{fields === null || hasFields ? (
					<button
						type="button"
						aria-label={`${open ? "Close" : "Open"} the ${op.name} form`}
						aria-expanded={open}
						aria-controls={formId}
						onClick={() => setOpen(!open)}
					>
						{open ? "Close" : "Open"}
					</button>
				) : (
					<button
						type="button"
						aria-label={`Run ${op.name}`}
						onClick={() => submit()}
						disabled={running || confirming !== null}
					>
						Run
					</button>
				)}
			</div>
			{open && fields === null && (
				<p id={formId} className="muted op-form">
					Inputs not supported in the page yet.
				</p>
			)}
			{open && hasFields && (
				<form id={formId} className="op-form" onSubmit={submit} noValidate>
					{fields.map((field) => (
						<FieldInput
							key={field.key}
							id={`${op.name}-${field.key}`}
							field={field}
							value={values[field.key]}
							cleared={cleared[field.key] === true}
							touched={touched[field.key] === true}
							onValue={(value) => {
								setValues((previous) => ({ ...previous, [field.key]: value }));
								setTouched((previous) => ({ ...previous, [field.key]: true }));
							}}
							onClear={(clear) =>
								setCleared((previous) => ({ ...previous, [field.key]: clear }))
							}
						/>
					))}
					<div className="op-actions">
						<button type="submit" disabled={running || confirming !== null}>
							{running ? "Running…" : "Run"}
						</button>
					</div>
				</form>
			)}
			{confirming !== null && (
				<div className="confirm" role="alert">
					<span>{COSTLY_WARNING}</span>
					<button type="button" onClick={() => void send(confirming)}>
						Confirm
					</button>
					<button type="button" onClick={() => setConfirming(null)}>
						Cancel
					</button>
				</div>
			)}
			{result?.kind === "ok" && (
				<pre>
					{result.text}
					{`\n(${result.ms} ms)`}
				</pre>
			)}
			{result?.kind === "error" && (
				<pre className="bad">
					{result.code !== null && (
						<strong className="error-code">{result.code}</strong>
					)}
					{result.code !== null && "\n"}
					{result.text}
					{result.ms !== null && `\n(${result.ms} ms)`}
				</pre>
			)}
		</li>
	);
}

function FieldInput({
	id,
	field,
	value,
	cleared,
	touched,
	onValue,
	onClear,
}: {
	id: string;
	field: Field;
	value: string | boolean | undefined;
	cleared: boolean;
	touched: boolean;
	onValue: (value: string | boolean) => void;
	onClear: (clear: boolean) => void;
}) {
	const text = typeof value === "string" ? value : "";
	const placeholder = placeholderOf(field);
	let control: ReactNode;
	switch (field.kind) {
		case "boolean":
			control = (
				<span className="check">
					<input
						id={id}
						type="checkbox"
						checked={value === true}
						disabled={cleared}
						onChange={(event) => onValue(event.target.checked)}
					/>
					{!field.required && !touched && (
						<span className="muted">not sent until changed</span>
					)}
				</span>
			);
			break;
		case "enum":
			control = (
				<select
					id={id}
					value={text}
					disabled={cleared}
					required={field.required}
					onChange={(event) => onValue(event.target.value)}
				>
					<option value="">
						{field.default !== undefined
							? placeholder
							: field.required
								? "choose…"
								: "not sent"}
					</option>
					{(field.choices ?? []).map((choice, index) => (
						<option key={String(choice)} value={String(index)}>
							{String(choice)}
						</option>
					))}
				</select>
			);
			break;
		default:
			control = (
				<input
					id={id}
					type={
						field.kind === "number" || field.kind === "integer"
							? "number"
							: "text"
					}
					step={field.kind === "integer" ? 1 : "any"}
					value={text}
					placeholder={placeholder}
					disabled={cleared}
					required={field.required}
					onChange={(event) => onValue(event.target.value)}
				/>
			);
	}
	return (
		<div className="field">
			<label htmlFor={id}>
				{field.label}
				{field.required && (
					<span className="required" title="required">
						{" "}
						*
					</span>
				)}
			</label>
			<div className="field-control">
				{control}
				{field.nullable && (
					<label className="check">
						<input
							type="checkbox"
							checked={cleared}
							aria-label={`Clear ${field.label.toLowerCase()} (send null)`}
							onChange={(event) => onClear(event.target.checked)}
						/>
						clear (send null)
					</label>
				)}
			</div>
			{field.description && (
				<div className="field-hint muted">{field.description}</div>
			)}
		</div>
	);
}
