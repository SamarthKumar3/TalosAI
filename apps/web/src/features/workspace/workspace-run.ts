import type { EvaluationRun, Message, RuntimeEvent } from "@/lib/contracts";
import { parseSseFrames, runtimeEventFromFrame } from "@/lib/sse";
import type { DraftMessage } from "./workspace-view";

export function ragUploadLimits(config: Record<string, unknown>) {
  const rag = config.rag as { allowed_extensions?: unknown; max_source_bytes?: unknown } | undefined;
  return {
    allowedExtensions: Array.isArray(rag?.allowed_extensions)
      ? rag.allowed_extensions.filter((value): value is string => typeof value === "string")
      : [],
    maxSourceBytes: Number(rag?.max_source_bytes ?? 0),
  };
}

type StreamResult = {
  completed: boolean;
  failure: string | null;
};

function streamEventFailure(event: RuntimeEvent, current: string | null): string | null {
  if (event.type === "run.cancelled") return "Generation stopped.";
  if (event.type !== "run.failed") return current;
  return typeof event.payload.message === "string"
    ? event.payload.message
    : "The Talos run failed. Try again.";
}

export async function consumeChatStream(
  response: Response,
  onRuntimeEvent: (event: RuntimeEvent) => void,
): Promise<StreamResult> {
  if (!response.ok || !response.body) {
    throw new Error(`Talos streaming failed with HTTP ${response.status}`);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let completed = false;
  let failure: string | null = null;
  while (true) {
    const { done, value } = await reader.read();
    buffer += decoder.decode(value, { stream: !done });
    const parsed = parseSseFrames(buffer);
    buffer = parsed.remainder;
    for (const frame of parsed.frames) {
      const runtimeEvent = runtimeEventFromFrame(frame);
      completed ||= runtimeEvent.type === "response.completed";
      failure = streamEventFailure(runtimeEvent, failure);
      onRuntimeEvent(runtimeEvent);
    }
    if (done) return { completed, failure };
  }
}

export function optimisticMessages(input: string, attachments: Message["attachments"] = []) {
  const timestamp = new Date().toISOString();
  const userId = `optimistic-user-${crypto.randomUUID()}`;
  const assistantId = `streaming-assistant-${crypto.randomUUID()}`;
  return {
    userId,
    assistantId,
    messages: [
      { id: userId, role: "user", content: input, created_at: timestamp, attachments },
      { id: assistantId, role: "assistant", content: "", created_at: timestamp, attachments: [], pending: true },
    ] satisfies DraftMessage[],
  };
}

export function evaluationGateStatus(run: EvaluationRun): string {
  if (!run.summary) return "Awaiting results";
  return run.summary.gate.passed ? "Gate passed" : "Gate failed";
}
