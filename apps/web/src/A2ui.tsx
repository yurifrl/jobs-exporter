// Renders the UI the chat's model sends with the `render_ui` tool (D70,
// proposed): A2UI v0.9 messages, already compiled and checked by the API,
// drawn with A2UI's basic catalog. A button's event goes back to the chat.

import { A2uiSurface, type ReactCatalogComponent } from "@a2ui/react/v0_9";
import {
	type ActionPayload,
	MessageProcessor,
	type ProcessableMessage,
} from "@a2ui/web_core/v0_9";
import {
	basicCatalog,
	injectBasicCatalogStyles,
} from "@a2ui/web_core/v0_9/basic_catalog";
import { useEffect, useRef, useState } from "react";

let stylesInjected = false;

/** The catalog's stylesheet, once per page. Colours follow styles.css. */
function useA2uiStyles() {
	useEffect(() => {
		if (!stylesInjected) {
			injectBasicCatalogStyles();
			stylesInjected = true;
		}
	}, []);
}

/** The tool output, or null when it is not one. */
export function renderedMessages(output: unknown): ProcessableMessage[] | null {
	if (typeof output !== "object" || output === null) return null;
	const messages = (output as { messages?: unknown }).messages;
	return Array.isArray(messages) ? (messages as ProcessableMessage[]) : null;
}

/** One answer's UI. Each answer gets its own processor, so surface IDs never clash. */
export function A2uiAnswer({
	messages,
	onAction,
}: {
	messages: ProcessableMessage[];
	onAction: (action: ActionPayload) => void;
}) {
	useA2uiStyles();
	const handler = useRef(onAction);
	handler.current = onAction;
	const [state] = useState(() => {
		const processor = new MessageProcessor<ReactCatalogComponent>(
			[basicCatalog],
			(action) => handler.current(action),
		);
		try {
			processor.processMessages(messages);
			return { processor, error: null as string | null };
		} catch (error) {
			return {
				processor,
				error: error instanceof Error ? error.message : String(error),
			};
		}
	});
	const surfaces = Array.from(state.processor.model.surfacesMap.values());
	return (
		<div className="a2ui-answer">
			{state.error !== null && (
				<p className="bad small">The UI could not be drawn: {state.error}</p>
			)}
			{surfaces.map((surface) => (
				<A2uiSurface key={surface.id} surface={surface} />
			))}
		</div>
	);
}

/** What the chat sends when a button in a rendered UI is clicked. */
export function actionMessage(action: ActionPayload): string {
	return `UI action "${action.name}": ${JSON.stringify(action.context ?? {})}`;
}
