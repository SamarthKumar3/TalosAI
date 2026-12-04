import { PencilIcon, SendIcon } from "@/components/icons";

export const MAX_QUEUED_MESSAGES = 3;

export type QueuedMessage = {
  id: string;
  text: string;
  repositoryMode: boolean;
  steeringRun?: string;
  sending?: boolean;
};

export function QueuedMessageList({ messages, editing, canSteer, locked, onEdit, onSteer }: Readonly<{
  messages: readonly QueuedMessage[];
  editing?: string;
  canSteer: boolean;
  locked: boolean;
  onEdit: (item: QueuedMessage) => void;
  onSteer: (item: QueuedMessage) => void;
}>) {
  const visible = messages.filter((message) => message.id !== editing);
  if (!visible.length) return null;
  return <ol className="queued-messages" aria-label="Queued messages">
    {visible.map((message) => <li className="queued-message" key={message.id}>
      <span className="queued-label">{message.sending ? "Sending…" : message.steeringRun ? "Steering…" : "Queued"}</span>
      <span className="queued-preview">{message.text.replace(/\s+/g, " ")}</span>
      <button className="queue-button" type="button" aria-label="Edit queued message" title="Edit queued message"
        disabled={locked || !!editing || message.sending || !!message.steeringRun} onClick={() => onEdit(message)}><PencilIcon /></button>
      <span className="queue-steer">
        <button className="queue-button" type="button" aria-label="Send now" aria-describedby={`steer-${message.id}`}
          disabled={locked || !canSteer || message.sending || !!message.steeringRun} onClick={() => onSteer(message)}><SendIcon /></button>
        <span className="queue-tooltip" role="tooltip" id={`steer-${message.id}`}>Send now (steer the model without interrupting)</span>
      </span>
    </li>)}
  </ol>;
}
