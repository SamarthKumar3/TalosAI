export type ContextEstimate = {
  used_tokens: number;
  usable_input_tokens: number;
  context_window_tokens: number;
  reserved_output_tokens: number;
  estimated: boolean;
  includes_retrieval: boolean;
};

export type HumanInput = {
  id: string;
  run_id: string;
  kind: "question" | "approval";
  question: string;
  options: string[];
  index: number;
  total: number;
  details?: Record<string, unknown> | null;
};

export type HumanAnswer = { option: number } | { custom: string };

export type RuntimeEvent = {
  event_id: string;
  type:
    | "run.started" | "response.delta" | "response.completed" | "usage.recorded"
    | "run.completed" | "run.cancelled" | "run.failed" | "tool.completed"
    | "tool.failed" | "guardrail.blocked" | "retrieval.completed" | "model.retrying"
    | "memory.summary_created" | "memory.compacting" | "run.reconciled" | "span.completed"
    | "run.human_input_required" | "run.resumed" | "run.steering_applied";
  run_id: string;
  conversation_id: string;
  sequence: number;
  schema_version: number;
  occurred_at: string;
  payload: Record<string, unknown>;
};
