// Which cards a carousel rail shows, from its scroll metrics.

export type CarouselPosition = {
	/** 1-based index of the first card in view. */
	first: number;
	last: number;
	atStart: boolean;
	atEnd: boolean;
};

export function carouselPosition(m: {
	scrollLeft: number;
	clientWidth: number;
	scrollWidth: number;
	cardWidth: number;
	gap: number;
	count: number;
}): CarouselPosition {
	const { scrollLeft, clientWidth, scrollWidth, cardWidth, gap, count } = m;
	const atStart = scrollLeft <= 1;
	const atEnd = scrollLeft + clientWidth >= scrollWidth - 1;
	const step = cardWidth + gap;
	if (count === 0) return { first: 0, last: 0, atStart, atEnd };
	if (step <= 0) return { first: 1, last: count, atStart, atEnd };
	const inView = Math.max(1, Math.floor((clientWidth + gap) / step + 0.05));
	const first = atEnd
		? Math.max(1, count - inView + 1)
		: Math.min(count, Math.round(scrollLeft / step) + 1);
	const last = atEnd ? count : Math.min(count, first + inView - 1);
	return { first, last, atStart, atEnd };
}
