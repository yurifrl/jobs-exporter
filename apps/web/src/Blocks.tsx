// Draws a document from `@exporter/blocks` with json-render's React renderer
// (L1 of the study plan): one plain component per catalog entry, styled by
// styles.css. In the chat it draws what the model sends with `render_ui`,
// already checked by the API; a button's or a table row's action goes back
// to the chat through `onAction`.

import {
	type CheckError,
	catalog,
	check,
	type Document,
	type SendParams,
} from "@exporter/blocks";
import {
	type Components,
	defineRegistry,
	JSONUIProvider,
	Renderer,
	useActions,
} from "@json-render/react";
import { useMemo, useRef } from "react";

type Cell = string | number | boolean | null;

function cellText(value: Cell): string {
	if (value === null) return "—";
	if (typeof value === "boolean") return value ? "yes" : "no";
	return String(value);
}

/** A table row's action runs the catalog's `send` action, as a button's `on.press` does. */
function RowAction({ action }: { action: SendParams & { label: string } }) {
	const { execute } = useActions();
	const { label, ...params } = action;
	return (
		<button
			type="button"
			onClick={() => void execute({ action: "send", params })}
		>
			{label}
		</button>
	);
}

const components: Components<typeof catalog> = {
	Stack: ({ props, children }) => (
		<div className={props.direction === "row" ? "ui-row" : "ui-stack"}>
			{children}
		</div>
	),
	Card: ({ props, children }) => (
		<section className="ui-card">
			{props.title && <h4 className="ui-card-title">{props.title}</h4>}
			<div className="ui-stack">{children}</div>
		</section>
	),
	Heading: ({ props }) => {
		const level = props.level ?? 2;
		const Tag = level === 1 ? "h3" : level === 2 ? "h4" : "h5";
		return <Tag className={`ui-h ui-h${level}`}>{props.text}</Tag>;
	},
	Text: ({ props }) => (
		<p
			className={props.variant === "caption" ? "ui-text ui-caption" : "ui-text"}
		>
			{props.text}
		</p>
	),
	List: ({ props }) => {
		const Tag = props.ordered ? "ol" : "ul";
		return (
			<Tag className="ui-list">
				{props.items.map((item, index) => (
					// biome-ignore lint/suspicious/noArrayIndexKey: items are plain texts that may repeat
					<li key={index}>{item}</li>
				))}
			</Tag>
		);
	},
	Table: ({ props }) => {
		const actions = props.rows.some((row) => row.action !== undefined);
		const numeric = props.columns.map((_, column) =>
			props.rows.every((row) => {
				const value = row.cells[column];
				return typeof value === "number" || value === null;
			}),
		);
		return (
			<div className="table-wrap ui-table">
				<table>
					<thead>
						<tr>
							{props.columns.map((column, index) => (
								<th
									// biome-ignore lint/suspicious/noArrayIndexKey: column headers may repeat
									key={index}
									className={numeric[index] ? "num" : undefined}
								>
									{column}
								</th>
							))}
							{actions && <th aria-label="Actions" />}
						</tr>
					</thead>
					<tbody>
						{props.rows.map((row, rowIndex) => (
							// biome-ignore lint/suspicious/noArrayIndexKey: rows have no id
							<tr key={rowIndex}>
								{row.cells.map((value, column) => (
									<td
										// biome-ignore lint/suspicious/noArrayIndexKey: cells have no id
										key={column}
										className={numeric[column] ? "num" : "wrap"}
									>
										{cellText(value)}
									</td>
								))}
								{actions && (
									<td className="actions">
										{row.action && <RowAction action={row.action} />}
									</td>
								)}
							</tr>
						))}
					</tbody>
				</table>
			</div>
		);
	},
	Button: ({ props, emit }) => (
		<button
			type="button"
			className={
				props.variant === "secondary" ? "ui-button" : "ui-button primary"
			}
			onClick={() => emit("press")}
		>
			{props.label}
		</button>
	),
	Divider: () => <hr className="ui-divider" />,
};

/** The tool output as a checked document, or the errors that stop it being drawn. */
export function documentOf(
	output: unknown,
): { document: Document } | { errors: CheckError[] } {
	const result = check(output);
	return result.ok ? { document: result.document } : { errors: result.errors };
}

/** One drawn document. `onAction` gets every `send` action its buttons and rows fire. */
export function Blocks({
	document,
	onAction,
}: {
	document: Document;
	onAction: (params: SendParams) => void;
}) {
	const handler = useRef(onAction);
	handler.current = onAction;
	const { registry, handlers } = useMemo(
		() =>
			defineRegistry(catalog, {
				components,
				actions: {
					send: async (params) => {
						if (params) handler.current(params);
					},
				},
			}),
		[],
	);
	const actionHandlers = useMemo(
		() =>
			handlers(
				() => undefined,
				() => ({}),
			),
		[handlers],
	);
	return (
		<div className="ui-answer">
			<JSONUIProvider registry={registry} handlers={actionHandlers}>
				<Renderer spec={document} registry={registry} />
			</JSONUIProvider>
		</div>
	);
}
