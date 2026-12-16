import { type FormEvent, useCallback, useState } from "react";
import {
	client,
	existingCompanyId,
	type Failure,
	failureOf,
} from "../client.ts";
import {
	ErrorNote,
	ExternalLink,
	formatDate,
	formatNumber,
	LoadGate,
	useLoad,
} from "../components/ui.tsx";

/** The most companies one request lists; the user's own list is far smaller. */
const LIMIT = 500;

export function Companies() {
	const load = useCallback(() => client.companies.list({ limit: LIMIT }), []);
	const companies = useLoad(load);
	// How many applications each company has linked, for its War room link.
	const loadLinked = useCallback(
		() => client.submissions.list({ limit: LIMIT }),
		[],
	);
	const linked = useLoad(loadLinked);
	const linkedCount = new Map<number, number>();
	for (const s of linked.data?.submissions ?? []) {
		if (s.companyId !== null)
			linkedCount.set(s.companyId, (linkedCount.get(s.companyId) ?? 0) + 1);
	}

	return (
		<>
			<section className="panel">
				<div className="panel-head">
					<h2>Companies</h2>
					{companies.data !== null && (
						<span className="muted">
							{formatNumber(companies.data.total)} found
						</span>
					)}
				</div>
				<LoadGate loaded={companies} what="companies">
					{(data) =>
						data.companies.length === 0 ? (
							<p className="empty">
								No companies yet. Create one below, or ask an AI to.
							</p>
						) : (
							<>
								<div className="table-wrap">
									<table>
										<thead>
											<tr>
												<th>Name</th>
												<th>Website</th>
												<th>Updated</th>
												<th>Study</th>
											</tr>
										</thead>
										<tbody>
											{data.companies.map((company) => {
												const href = `#company/${company.id}`;
												return (
													<tr key={company.id}>
														<td>
															<a
																href={href}
																onClick={(e) => e.stopPropagation()}
															>
																{company.name}
															</a>
														</td>
														<td>
															<ExternalLink href={company.website}>
																{company.website}
															</ExternalLink>
														</td>
														<td className="nowrap">
															{formatDate(company.updatedAt)}
														</td>
														<td className="nowrap">
															{(linkedCount.get(company.id) ?? 0) > 0 && (
																<a href={`#study/company/${company.id}`}>
																	War room
																</a>
															)}
														</td>
													</tr>
												);
											})}
										</tbody>
									</table>
								</div>
								{data.total > data.companies.length && (
									<p className="muted small">
										Showing the first {formatNumber(data.companies.length)} of{" "}
										{formatNumber(data.total)}.
									</p>
								)}
							</>
						)
					}
				</LoadGate>
			</section>
			<NewCompany onCreated={() => companies.reload({ quiet: true })} />
		</>
	);
}

function NewCompany({ onCreated }: { onCreated: () => void }) {
	const [name, setName] = useState("");
	const [website, setWebsite] = useState("");
	const [message, setMessage] = useState<string | null>(null);
	const [failure, setFailure] = useState<Failure | null>(null);
	const [created, setCreated] = useState<{ id: number; name: string } | null>(
		null,
	);
	const [busy, setBusy] = useState(false);
	const existingId = failure === null ? null : existingCompanyId(failure);

	async function submit(event: FormEvent) {
		event.preventDefault();
		setFailure(null);
		setCreated(null);
		setMessage(null);
		if (name.trim() === "") {
			setMessage("A name is required.");
			return;
		}
		setBusy(true);
		try {
			const company = await client.companies.create({
				name: name.trim(),
				...(website.trim() === "" ? {} : { website: website.trim() }),
			});
			setCreated({ id: company.id, name: company.name });
			setName("");
			setWebsite("");
			onCreated();
		} catch (error) {
			setFailure(failureOf(error));
		}
		setBusy(false);
	}

	return (
		<section className="panel">
			<div className="panel-head">
				<h2>New company</h2>
			</div>
			<form className="sm-form sm-edit" onSubmit={submit} noValidate>
				<div className="sm-form-row">
					<label>
						<span>
							Name <span className="required">*</span>
						</span>
						<input value={name} onChange={(e) => setName(e.target.value)} />
					</label>
					<label>
						Website
						<input
							value={website}
							onChange={(e) => setWebsite(e.target.value)}
							placeholder="https://"
						/>
					</label>
				</div>
				{message !== null && <p className="field-error">{message}</p>}
				{failure !== null && (
					<ErrorNote failure={failure} what="Could not create the company" />
				)}
				{existingId !== null && (
					<p>
						This company already exists:{" "}
						<a href={`#company/${existingId}`}>open it</a>.
					</p>
				)}
				{created !== null && (
					<p className="good">
						Created <a href={`#company/${created.id}`}>{created.name}</a>.
					</p>
				)}
				<div className="op-actions">
					<button type="submit" disabled={busy}>
						{busy ? "Creating…" : "Create company"}
					</button>
				</div>
			</form>
		</section>
	);
}
