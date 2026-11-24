import { useCallback } from "react";
import { client } from "../../client.ts";
import { LoadGate, useLoad } from "../../components/ui.tsx";

/** A placeholder: the CV editor is being rebuilt (SM8). It lists the CVs by name. */
export function CvPage({ id }: { id: number | null }) {
	const load = useCallback(() => client.cv.listVersions({}), []);
	const versions = useLoad(load);

	return (
		<section className="panel">
			<div className="panel-head">
				<h2>CV</h2>
			</div>
			<p className="muted">
				The CV editor is being rebuilt. Until then the CVs are listed here; the
				submission page still attaches one.
			</p>
			<LoadGate loaded={versions} what="CVs">
				{(data) =>
					data.versions.length === 0 ? (
						<p className="empty">No CVs yet.</p>
					) : (
						<ul>
							{data.versions.map((version) => (
								<li key={version.id}>
									{version.id === id ? (
										<strong>{version.name}</strong>
									) : (
										<a href={`#cv/${version.id}`}>{version.name}</a>
									)}
									{version.needsApproval && (
										<span className="muted"> (needs approval)</span>
									)}
								</li>
							))}
						</ul>
					)
				}
			</LoadGate>
		</section>
	);
}
