import type { CvVersionItem } from "@exporter/contract";
import {
	type DragEvent,
	type KeyboardEvent,
	useEffect,
	useRef,
	useState,
} from "react";
import { client } from "../../client.ts";
import { useCv } from "./CvState.tsx";

/** Which picks are siblings: the same kind, and for a bullet the same parent. */
function listOf(item: CvVersionItem): string {
	return item.kind === "bullet" ? `bullets:${item.parentId}` : item.kind;
}

type Dragging = { list: string; id: number };
type Over = { id: number; after: boolean };

export type Sorting = {
	/** Put on an element that can be dropped on: marks the drop place and takes the drop. */
	target(
		item: CvVersionItem,
		horizontal?: boolean,
	): {
		className: string;
		"data-sortable": string;
		onDragOver: (event: DragEvent<HTMLElement>) => void;
		onDrop: (event: DragEvent<HTMLElement>) => void;
	};
	/** Put on the handle: it drags, and the arrow keys move the item. */
	grip(item: CvVersionItem): {
		draggable: true;
		"data-grip": number;
		onDragStart: (event: DragEvent<HTMLElement>) => void;
		onDragEnd: () => void;
		onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
	};
	canMove(item: CvVersionItem, delta: -1 | 1): boolean;
	move(item: CvVersionItem, delta: -1 | 1): void;
};

/**
 * Reordering of picks among their siblings: by dragging the handle, or with
 * `move` (the row menu and the arrow keys on the handle). Each ends in one
 * `cv.setPicks` with the whole list in its new order.
 */
export function useSorting(): Sorting {
	const { cv, run } = useCv();
	const [dragging, setDragging] = useState<Dragging | null>(null);
	const [over, setOver] = useState<Over | null>(null);
	// The handlers read these, so the first drag-over after a drag starts is not missed.
	const draggingNow = useRef<Dragging | null>(null);
	const overNow = useRef<Over | null>(null);
	const refocus = useRef<number | null>(null);

	// After a keyboard move the handle may have been re-inserted: give it the focus back.
	// biome-ignore lint/correctness/useExhaustiveDependencies: runs when the CV reloads
	useEffect(() => {
		if (refocus.current !== null) {
			document
				.querySelector<HTMLElement>(`[data-grip="${refocus.current}"]`)
				?.focus();
			refocus.current = null;
		}
	}, [cv]);

	const siblings = (list: string) =>
		cv.items.filter((item) => listOf(item) === list).map((item) => item.id);

	function save(list: string, ids: number[]) {
		const before = siblings(list);
		if (ids.every((id, index) => id === before[index])) {
			return Promise.resolve();
		}
		return run(`order:${list}`, () =>
			client.cv.setPicks({ id: cv.id, order: ids }),
		);
	}

	function move(item: CvVersionItem, delta: -1 | 1) {
		const list = listOf(item);
		const ids = siblings(list);
		const from = ids.indexOf(item.id);
		const to = from + delta;
		if (from < 0 || to < 0 || to >= ids.length) {
			return;
		}
		ids.splice(from, 1);
		ids.splice(to, 0, item.id);
		refocus.current = item.id;
		void save(list, ids);
	}

	return {
		target(item, horizontal = false) {
			const list = listOf(item);
			const className = [
				dragging?.id === item.id ? "dragging" : "",
				over?.id === item.id && dragging?.list === list
					? over.after
						? "drop-after"
						: "drop-before"
					: "",
			]
				.filter((name) => name !== "")
				.join(" ");
			return {
				className,
				"data-sortable": String(item.id),
				onDragOver(event) {
					const current = draggingNow.current;
					if (current === null || current.list !== list) {
						return;
					}
					event.preventDefault();
					if (current.id === item.id) {
						overNow.current = null;
						setOver(null);
						return;
					}
					const box = event.currentTarget.getBoundingClientRect();
					const after = horizontal
						? event.clientX > box.left + box.width / 2
						: event.clientY > box.top + box.height / 2;
					overNow.current = { id: item.id, after };
					setOver((was) =>
						was?.id === item.id && was.after === after
							? was
							: { id: item.id, after },
					);
				},
				onDrop(event) {
					const current = draggingNow.current;
					if (current === null || current.list !== list) {
						return;
					}
					event.preventDefault();
					const after =
						overNow.current?.id === item.id ? overNow.current.after : false;
					const ids = siblings(list).filter((id) => id !== current.id);
					const at = ids.indexOf(item.id) + (after ? 1 : 0);
					ids.splice(at, 0, current.id);
					draggingNow.current = null;
					overNow.current = null;
					setDragging(null);
					setOver(null);
					void save(list, ids);
				},
			};
		},
		grip(item) {
			return {
				draggable: true,
				"data-grip": item.id,
				onDragStart(event) {
					const host = event.currentTarget.closest("[data-sortable]");
					if (host) {
						event.dataTransfer.setDragImage(host, 12, 12);
					}
					event.dataTransfer.effectAllowed = "move";
					event.dataTransfer.setData("text/plain", String(item.id));
					draggingNow.current = { list: listOf(item), id: item.id };
					setDragging(draggingNow.current);
				},
				onDragEnd() {
					draggingNow.current = null;
					overNow.current = null;
					setDragging(null);
					setOver(null);
				},
				onKeyDown(event) {
					const delta =
						event.key === "ArrowUp" || event.key === "ArrowLeft"
							? -1
							: event.key === "ArrowDown" || event.key === "ArrowRight"
								? 1
								: 0;
					if (delta !== 0) {
						event.preventDefault();
						move(item, delta);
					}
				},
			};
		},
		canMove(item, delta) {
			const ids = siblings(listOf(item));
			const to = ids.indexOf(item.id) + delta;
			return to >= 0 && to < ids.length;
		},
		move,
	};
}
