import type {
	CompanyDetail,
	CompanyUpdateInput,
	Person,
	PersonUpdateInput,
} from "@exporter/contract";
import { type FormEvent, useCallback, useId, useState } from "react";
import {
	client,
	existingCompanyId,
	type Failure,
	failureOf,
} from "../client.ts";
import {
	CopyButton,
	ErrorNote,
	ExternalLink,
	formatDate,
	formatNumber,
	LoadGate,
	useLoad,
} from "../components/ui.tsx";
import { navigate } from "../route.ts";

/**
 * Runs one call at a time for one control: clears the last failure, shows
 * `busy`, keeps the failure when the call fails, calls `onDone` when it works.
 */
function useAction(onDone: () => void) {
	const [failure, setFailure] = useState<Failure | null>(null);
	const [busy, setBusy] = useState(false);
	async function run(call: () => Promise<unknown>): Promise<boolean> {
		setFailure(null);
		setBusy(true);
		try {
			await call();
			onDone();
			setBusy(false);
			return true;
		} catch (error) {
			setFailure(failureOf(error));
			setBusy(false);
			return false;
		}
	}
	return { failure, busy, run };
}

export function Company({ id }: { id: number | null }) {
	const load = useCallback(() => {
		if (id === null) {
			return Promise.reject(new Error("No company ID in the address."));
		}
		return client.companies.get({ id });
	}, [id]);
	const loaded = useLoad(load);
	const { reload } = loaded;
	const refresh = useCallback(() => reload({ quiet: true }), [reload]);

	return (
		<section className="panel">
			<div className="panel-head">
				<a href="#companies">← Back to companies</a>
				<button
					type="button"
					disabled={loaded.loading}
					onClick={() => reload()}
				>
					Refresh
				</button>
			</div>
			<LoadGate loaded={loaded} what="the company">
				{(company) => (
					<Body key={company.id} company={company} onSaved={refresh} />
				)}
			</LoadGate>
		</section>
	);
}

function Body({
	company,
	onSaved,
}: {
	company: CompanyDetail;
	onSaved: () => void;
}) {
	const remove = useAction(() => navigate("#companies"));
	const update = (change: Omit<CompanyUpdateInput, "id">) =>
		client.companies.update({ id: company.id, ...change });

	return (
		<article className="sm-edit">
			<div className="sm-header">
				<h2>{company.name}</h2>
				<div className="sm-line">
					<a href={`#study/company/${company.id}`}>War room</a>
					<button
						type="button"
						disabled={remove.busy}
						onClick={() => {
							if (
								window.confirm(
									`Delete the company "${company.name}" and its ${company.people.length} people? Its submissions stay, unlinked. This cannot be undone.`,
								)
							) {
								void remove.run(() =>
									client.companies.delete({ id: company.id }),
								);
							}
						}}
					>
						Delete company
					</button>
				</div>
				{remove.failure !== null && (
					<ErrorNote
						failure={remove.failure}
						what="Could not delete the company"
					/>
				)}
			</div>

			<div className="sm-company-grid">
				<Editable
					label="Name"
					value={company.name}
					required
					save={(value) => update({ name: value ?? undefined })}
					onSaved={onSaved}
				/>
				<Editable
					label="Website"
					value={company.website}
					link
					save={(value) => update({ website: value })}
					onSaved={onSaved}
				/>
				<Editable
					label="LinkedIn"
					value={company.linkedinUrl}
					link
					save={(value) => update({ linkedinUrl: value })}
					onSaved={onSaved}
				/>
				<Editable
					label="What the company does"
					value={company.description}
					multiline
					save={(value) => update({ description: value })}
					onSaved={onSaved}
				/>
				<Editable
					label="Notes"
					value={company.notes}
					multiline
					save={(value) => update({ notes: value })}
					onSaved={onSaved}
				/>
			</div>

			<div className="sm-section">
				<h3>People</h3>
				<p className="muted small">
					The app never sends a message. Copy it and send it yourself.
				</p>
				{company.people.length === 0 ? (
					<p className="empty">No people yet.</p>
				) : (
					company.people.map((person) => (
						<PersonCard
							key={person.id}
							companyId={company.id}
							person={person}
							onSaved={onSaved}
						/>
					))
				)}
				<AddPerson companyId={company.id} onSaved={onSaved} />
			</div>

			<div className="sm-section">
				<h3>Submissions</h3>
				{company.submissions.length === 0 ? (
					<p className="empty">No submissions are linked to this company.</p>
				) : (
					<>
						<div className="table-wrap">
							<table>
								<thead>
									<tr>
										<th>Title</th>
										<th>Stage</th>
										<th>Entered</th>
									</tr>
								</thead>
								<tbody>
									{company.submissions.map((submission) => (
										<tr key={submission.id}>
											<td>
												<a href={`#submission/${submission.id}`}>
													{submission.title}
												</a>
											</td>
											<td>
												<span
													className={`badge stage-${submission.currentStage}`}
												>
													{submission.currentStage}
												</span>
											</td>
											<td className="nowrap">
												{formatDate(submission.stageEnteredAt)}
											</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
						{company.submissionsTotal > company.submissions.length && (
							<p className="muted small">
								Showing {formatNumber(company.submissions.length)} of{" "}
								{formatNumber(company.submissionsTotal)}.
							</p>
						)}
					</>
				)}
			</div>
		</article>
	);
}

/**
 * One value edited in place. It saves when the box loses focus and its content
 * changed; emptying it sends `null`, except for a `required` value, which
 * shows a message and does not save.
 */
function Editable({
	label,
	value,
	multiline = false,
	required = false,
	link = false,
	copy = false,
	save,
	onSaved,
}: {
	label: string;
	value: string | null;
	multiline?: boolean;
	required?: boolean;
	/** Offer the saved value as a link. */
	link?: boolean;
	/** Offer a copy button for the text in the box. */
	copy?: boolean;
	save: (value: string | null) => Promise<unknown>;
	onSaved: () => void;
}) {
	const [draft, setDraft] = useState(value ?? "");
	const [seen, setSeen] = useState(value);
	// When the stored value changes (a save, a refresh), the box shows it.
	if (seen !== value) {
		setSeen(value);
		setDraft(value ?? "");
	}
	const [message, setMessage] = useState<string | null>(null);
	const action = useAction(onSaved);
	const existingId =
		action.failure === null ? null : existingCompanyId(action.failure);
	const id = useId();

	function blur() {
		const next = draft.trim() === "" ? null : draft.trim();
		if (next === value) {
			setMessage(null);
			return;
		}
		if (next === null && required) {
			setMessage(`${label} cannot be empty.`);
			return;
		}
		setMessage(null);
		void action.run(() => save(next));
	}

	return (
		<div>
			<div className="sm-text-head">
				<label htmlFor={id}>{label}</label>
				{copy && <CopyButton text={draft} disabled={draft.trim() === ""} />}
			</div>
			{multiline ? (
				<textarea
					id={id}
					rows={4}
					value={draft}
					onChange={(e) => setDraft(e.target.value)}
					onBlur={blur}
				/>
			) : (
				<input
					id={id}
					value={draft}
					onChange={(e) => setDraft(e.target.value)}
					onBlur={blur}
				/>
			)}
			{link && value !== null && (
				<div className="sm-link-after">
					<ExternalLink href={value}>Open the link</ExternalLink>
				</div>
			)}
			{action.busy && <span className="muted small">Saving…</span>}
			{message !== null && <p className="field-error">{message}</p>}
			{action.failure !== null && (
				<ErrorNote
					failure={action.failure}
					what={`Could not save the ${label.toLowerCase()}`}
				/>
			)}
			{existingId !== null && (
				<p>
					<a href={`#company/${existingId}`}>Open the company with this name</a>
				</p>
			)}
		</div>
	);
}

function PersonCard({
	companyId,
	person,
	onSaved,
}: {
	companyId: number;
	person: Person;
	onSaved: () => void;
}) {
	const remove = useAction(onSaved);
	const update = (change: Omit<PersonUpdateInput, "id" | "personId">) =>
		client.companies.updatePerson({
			id: companyId,
			personId: person.id,
			...change,
		});

	return (
		<div className="sm-person">
			<div className="sm-person-grid">
				<Editable
					label="Name"
					value={person.name}
					required
					save={(value) => update({ name: value ?? undefined })}
					onSaved={onSaved}
				/>
				<Editable
					label="Role"
					value={person.role}
					save={(value) => update({ role: value })}
					onSaved={onSaved}
				/>
				<Editable
					label="LinkedIn"
					value={person.linkedinUrl}
					link
					save={(value) => update({ linkedinUrl: value })}
					onSaved={onSaved}
				/>
				<Editable
					label="Email"
					value={person.email}
					save={(value) => update({ email: value })}
					onSaved={onSaved}
				/>
				<div className="sm-person-wide">
					<Editable
						label="Message"
						value={person.message}
						multiline
						copy
						save={(value) => update({ message: value })}
						onSaved={onSaved}
					/>
				</div>
				<div className="sm-person-wide">
					<Editable
						label="Notes"
						value={person.notes}
						multiline
						save={(value) => update({ notes: value })}
						onSaved={onSaved}
					/>
				</div>
			</div>
			<div className="op-actions">
				<button
					type="button"
					disabled={remove.busy}
					onClick={() => {
						if (
							window.confirm(
								`Delete ${person.name}? Stage rows that named them lose the person. This cannot be undone.`,
							)
						) {
							void remove.run(() =>
								client.companies.deletePerson({
									id: companyId,
									personId: person.id,
								}),
							);
						}
					}}
				>
					Delete person
				</button>
			</div>
			{remove.failure !== null && (
				<ErrorNote
					failure={remove.failure}
					what="Could not delete the person"
				/>
			)}
		</div>
	);
}

function AddPerson({
	companyId,
	onSaved,
}: {
	companyId: number;
	onSaved: () => void;
}) {
	const [name, setName] = useState("");
	const [role, setRole] = useState("");
	const [linkedinUrl, setLinkedinUrl] = useState("");
	const [email, setEmail] = useState("");
	const [message, setMessage] = useState("");
	const [notes, setNotes] = useState("");
	const [problem, setProblem] = useState<string | null>(null);
	const action = useAction(onSaved);

	async function submit(event: FormEvent) {
		event.preventDefault();
		if (name.trim() === "") {
			setProblem("A name is required.");
			return;
		}
		setProblem(null);
		const ok = await action.run(() =>
			client.companies.addPerson({
				id: companyId,
				name: name.trim(),
				...(role.trim() === "" ? {} : { role: role.trim() }),
				...(linkedinUrl.trim() === ""
					? {}
					: { linkedinUrl: linkedinUrl.trim() }),
				...(email.trim() === "" ? {} : { email: email.trim() }),
				...(message.trim() === "" ? {} : { message }),
				...(notes.trim() === "" ? {} : { notes }),
			}),
		);
		if (ok) {
			setName("");
			setRole("");
			setLinkedinUrl("");
			setEmail("");
			setMessage("");
			setNotes("");
		}
	}

	return (
		<form className="sm-form" onSubmit={submit} noValidate>
			<strong>Add person</strong>
			<div className="sm-form-row">
				<label>
					<span>
						Name <span className="required">*</span>
					</span>
					<input value={name} onChange={(e) => setName(e.target.value)} />
				</label>
				<label>
					Role
					<input value={role} onChange={(e) => setRole(e.target.value)} />
				</label>
				<label>
					LinkedIn link
					<input
						value={linkedinUrl}
						onChange={(e) => setLinkedinUrl(e.target.value)}
						placeholder="https://"
					/>
				</label>
				<label>
					Email
					<input
						value={email}
						onChange={(e) => setEmail(e.target.value)}
						placeholder="name@example.com"
					/>
				</label>
			</div>
			<label>
				Message
				<textarea
					rows={3}
					value={message}
					onChange={(e) => setMessage(e.target.value)}
				/>
			</label>
			<label>
				Notes
				<textarea
					rows={2}
					value={notes}
					onChange={(e) => setNotes(e.target.value)}
				/>
			</label>
			{problem !== null && <p className="field-error">{problem}</p>}
			{action.failure !== null && (
				<ErrorNote failure={action.failure} what="Could not add the person" />
			)}
			<div className="op-actions">
				<button type="submit" disabled={action.busy}>
					{action.busy ? "Adding…" : "Add person"}
				</button>
			</div>
		</form>
	);
}
