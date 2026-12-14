import { AGENT_HARNESSES } from "@exporter/contract";
import { type FormEvent, useCallback, useState } from "react";
import { client, type Failure, failureOf } from "../../client.ts";
import { AgentInputs } from "../../components/AgentRunForm.tsx";
import { ErrorNote, useLoad } from "../../components/ui.tsx";

const BLANK = "";

/**
 * The "New chat" form: a blank chat on a harness, or a chat from an agent
 * file (its harness, shell and input fields come from the file).
 */
export function NewChat({
	disabled,
	reason,
	onCreated,
}: {
	disabled: boolean;
	reason: string | null;
	onCreated: (id: number) => void;
}) {
	const [open, setOpen] = useState(false);
	const [agentName, setAgentName] = useState(BLANK);
	const [values, setValues] = useState<Record<string, string>>({});
	const [title, setTitle] = useState("");
	const [text, setText] = useState("");
	const [harness, setHarness] =
		useState<(typeof AGENT_HARNESSES)[number]>("claude-code");
	const [busy, setBusy] = useState(false);
	const [failure, setFailure] = useState<Failure | null>(null);
	const [message, setMessage] = useState<string | null>(null);
	const loadAgents = useCallback(() => client.agents.list({}), []);
	const agents = useLoad(loadAgents);
	const valid = (agents.data?.agents ?? []).filter((agent) => agent.valid);
	const agent = valid.find((candidate) => candidate.name === agentName);

	const submit = async (event: FormEvent) => {
		event.preventDefault();
		setFailure(null);
		setMessage(null);
		if (agent !== undefined) {
			const missing = agent.inputs.find(
				(input) => input.required && (values[input.name] ?? "").trim() === "",
			);
			if (missing !== undefined) {
				setMessage(`${missing.name} is required.`);
				return;
			}
		}
		setBusy(true);
		try {
			const optional = {
				...(title.trim() === "" ? {} : { title }),
				...(text.trim() === "" ? {} : { text }),
			};
			const chat = await client.agents.chats.create(
				agent === undefined
					? { ...optional, harness }
					: {
							...optional,
							agent: agent.name,
							inputs: agent.inputs
								.map((input) => ({
									name: input.name,
									value: (values[input.name] ?? "").trim(),
								}))
								.filter((input) => input.value !== ""),
						},
			);
			setOpen(false);
			setTitle("");
			setText("");
			setValues({});
			onCreated(chat.id);
		} catch (error) {
			setFailure(failureOf(error));
		} finally {
			setBusy(false);
		}
	};

	if (!open) {
		return (
			<div>
				<button
					type="button"
					disabled={disabled}
					title={disabled ? (reason ?? undefined) : undefined}
					onClick={() => setOpen(true)}
				>
					New chat
				</button>
				{disabled && reason !== null && <p className="muted small">{reason}</p>}
			</div>
		);
	}
	return (
		<form className="chat-new" onSubmit={submit} noValidate>
			<label className="small">
				Agent{" "}
				<select
					value={agentName}
					onChange={(event) => {
						setAgentName(event.target.value);
						setValues({});
					}}
					aria-label="Agent"
				>
					<option value={BLANK}>Blank chat</option>
					{valid.map((candidate) => (
						<option
							key={candidate.name}
							value={candidate.name}
							title={candidate.description}
						>
							{candidate.name}
						</option>
					))}
				</select>
			</label>
			{agent === undefined ? (
				<label className="small">
					Harness{" "}
					<select
						value={harness}
						onChange={(event) =>
							setHarness(event.target.value as (typeof AGENT_HARNESSES)[number])
						}
						aria-label="Harness"
					>
						{AGENT_HARNESSES.map((name) => (
							<option key={name} value={name}>
								{name === "claude-code" ? "Claude Code" : name}
							</option>
						))}
					</select>
				</label>
			) : (
				<>
					<p className="muted small">
						{agent.description}
						<br />
						Harness: {agent.harness}
						{agent.shell && " · shell"}
					</p>
					<AgentInputs
						inputs={agent.inputs}
						values={values}
						onChange={setValues}
					/>
				</>
			)}
			<input
				value={title}
				onChange={(event) => setTitle(event.target.value)}
				placeholder="Title (optional)"
				aria-label="Title"
				maxLength={120}
			/>
			<textarea
				value={text}
				onChange={(event) => setText(event.target.value)}
				placeholder={
					agent === undefined ? "First message" : "First message (optional)"
				}
				aria-label="First message"
				rows={3}
			/>
			{message !== null && <p className="field-error">{message}</p>}
			{failure !== null && <ErrorNote failure={failure} />}
			<div>
				<button type="submit" disabled={busy}>
					{busy ? "Starting…" : "Start"}
				</button>{" "}
				<button type="button" onClick={() => setOpen(false)}>
					Cancel
				</button>
			</div>
		</form>
	);
}
