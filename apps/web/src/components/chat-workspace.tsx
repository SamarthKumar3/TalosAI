"use client";

import { type ChangeEvent, type KeyboardEvent, type SyntheticEvent, useCallback, useEffect, useRef, useState } from "react";
import type { AgentSummary, Conversation, ContextEstimate, EvaluationConfiguration, EvaluationDataset, EvaluationRun, GuardrailSettings, KnowledgeJobCreated, KnowledgeJobStatus, KnowledgePreview, RuntimeEvent, RuntimeFeatureSettings } from "@/lib/contracts";
import { appendTranscript } from "@/lib/speech-input";
import { apiJson } from "@/lib/talos-client/api-json";
import { GuardrailAdder } from "@/features/settings/settings-controls";
import { RuntimeFeaturePanels, RuntimeSettings } from "@/features/settings/runtime-settings";
import { useWhyAction } from "@/features/workspace/why-action";
import { useRepositoryIntel } from "@/features/workspace/repository-intel";
import { knowledgeContent, wait } from "@/features/workspace/workspace-utils";
import { ConversationContent, Composer, WorkspaceTopbar, type DraftMessage } from "@/features/workspace/workspace-view";
import { HumanInputCard } from "@/features/workspace/human-input-card";
import { MAX_QUEUED_MESSAGES, QueuedMessageList, type QueuedMessage } from "@/features/workspace/message-queue";
import type { HumanAnswer } from "@/lib/contracts";
import { consumeChatStream, evaluationGateStatus, optimisticMessages, ragUploadLimits } from "@/features/workspace/workspace-run";
import { useTheme } from "@/features/theme/use-theme";
import { ExtensionSettings } from "@/features/extensions/extension-settings";
import { validateModelCatalog, type ModelCatalog } from "@/features/settings/model-settings";
import { AppearanceSettings } from "@/features/theme/appearance-settings";
import { DebugSettings } from "@/features/settings/debug-settings";
import { useIsMobile } from "@/hooks/use-is-mobile";
import { MonitoringDashboard } from "@/features/monitoring/monitoring-dashboard";
import { TraceInspector } from "@/features/monitoring/trace-inspector";
import { EvaluationHistory } from "@/features/evaluations/evaluation-history";
import { CloseIcon, PlusIcon } from "./icons";
import { AttachmentPreview, type PreviewAttachment, type SelectedAttachment } from "./attachment-preview";
import { useSpeechInput } from "./use-speech-input";
import { WorkspaceSidebar, type SettingsSection } from "./workspace-sidebar";

export function ChatWorkspace() {
  const [models, setModels] = useState<ModelCatalog | null>(null);
  const [selectedModel, setSelectedModel] = useState("");
  const [modelChanging, setModelChanging] = useState(false);
  const [agent, setAgent] = useState<AgentSummary | null>(null);
  const [config, setConfig] = useState<Record<string, unknown>>({});
  const [guardrails, setGuardrails] = useState<GuardrailSettings | null>(null);
  const [runtimeFeatures, setRuntimeFeatures] = useState<RuntimeFeatureSettings | null>(null);
  const [guardrailMessage, setGuardrailMessage] = useState("");
  const [keywordDraft, setKeywordDraft] = useState("");
  const [profanityDraft, setProfanityDraft] = useState("");
  const [secretDraft, setSecretDraft] = useState("");
  const [pendingSecrets, setPendingSecrets] = useState<string[]>([]);
  const [removedSecretIds, setRemovedSecretIds] = useState<string[]>([]);
  const [settingsSaving, setSettingsSaving] = useState(false);
  const [settingsStatus, setSettingsStatus] = useState<string | null>(null);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [active, setActive] = useState<Conversation | null>(null);
  const pendingInput = active?.pending_input;
  const [messages, setMessages] = useState<DraftMessage[]>([]);
  const [prompt, setPrompt] = useState("");
  const queueStore = useRef<Record<string, QueuedMessage[]>>({});
  const [queueView, setQueueView] = useState<Record<string, QueuedMessage[]>>({});
  const editRef = useRef<{ id: string; draft: string } | null>(null);
  const [editingQueued, setEditingQueued] = useState<string | null>(null);
  const waitingForEdit = useRef<string | null>(null);
  const runningRef = useRef(false);
  const stopRequested = useRef(false);
  const queuedMessages = queueView[active?.id ?? ""] ?? [];
  const [contextEstimate, setContextEstimate] = useState<ContextEstimate | null>(null);
  const [loading, setLoading] = useState(true);
  const [streaming, setStreaming] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<SettingsSection>("tools");
  const [navigationOpen, setNavigationOpen] = useState(false);
  const isMobile = useIsMobile();
  const mobileNavigationOpen = isMobile && navigationOpen;
  const [runId, setRunId] = useState<string | null>(null);
  const [usage, setUsage] = useState<{ input: number; output: number } | null>(null);
  const [evaluationTab, setEvaluationTab] = useState<"run" | "history">("run");
  const [evaluationConfigurations, setEvaluationConfigurations] = useState<EvaluationConfiguration[]>([]);
  const [evaluationDatasets, setEvaluationDatasets] = useState<EvaluationDataset[]>([]);
  const [evaluationRuns, setEvaluationRuns] = useState<EvaluationRun[]>([]);
  const [evaluationLoading, setEvaluationLoading] = useState(false);
  const [evaluationSubmitting, setEvaluationSubmitting] = useState(false);
  const [evaluationError, setEvaluationError] = useState<string | null>(null);
  const [datasetName, setDatasetName] = useState("");
  const [datasetVersion, setDatasetVersion] = useState("1");
  const [datasetInput, setDatasetInput] = useState("");
  const [datasetExpected, setDatasetExpected] = useState("");
  const [selectedDataset, setSelectedDataset] = useState("");
  const [baselineConfiguration, setBaselineConfiguration] = useState("");
  const [candidateConfiguration, setCandidateConfiguration] = useState("");
  const [uploading, setUploading] = useState(false);
  const [uploadStatus, setUploadStatus] = useState<string | null>(null);
  const [attachment, setAttachment] = useState<SelectedAttachment | null>(null);
  const [previewAttachment, setPreviewAttachment] = useState<PreviewAttachment | null>(null);
  const { theme, toggleTheme, setTheme, skin, setSkin } = useTheme();
  const endRef = useRef<HTMLDivElement>(null);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const whyInputLocked = useRef(false);
  const speech = useSpeechInput((transcript) => {
    if (whyInputLocked.current) return;
    setPrompt((current) => appendTranscript(current, transcript));
    promptRef.current?.focus();
  });
  const why = useWhyAction(active?.id ?? null, messages.some((m) => m.role === "assistant" && !m.pending && !m.failed), speech.cancel, whyInputLocked);
  const repositoryIntel = useRepositoryIntel(active?.id ?? null, active?.repository, (id, repository) => {
    setActive((current) => current?.id === id ? { ...current, repository } : current);
  });
  const { allowedExtensions, maxSourceBytes } = ragUploadLimits(config);


  useEffect(() => () => {
    if (attachment?.previewUrl) URL.revokeObjectURL(attachment.previewUrl);
  }, [attachment]);



  const refreshConversations = useCallback(async () => {
    const items = await apiJson<Conversation[]>("conversations?limit=50");
    setConversations(items);
    return items;
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void apiJson<ModelCatalog>("models", { signal: controller.signal })
      .then(validateModelCatalog).then(setModels).catch(() => { if (!controller.signal.aborted) setModels(null); });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const [agentValue, configValue, guardrailValue, runtimeFeatureValue, items] = await Promise.all([
          apiJson<AgentSummary>("agent"),
          apiJson<Record<string, unknown>>("config"),
          apiJson<GuardrailSettings>("guardrails"),
          apiJson<RuntimeFeatureSettings>("runtime-settings"),
          refreshConversations(),
        ]);
        setAgent(agentValue);
        setSelectedModel(agentValue.model_alias ?? "");
        setConfig(configValue);
        setGuardrails(guardrailValue);
        setRuntimeFeatures(runtimeFeatureValue);
        setGuardrailMessage(guardrailValue.block_message);
        if (items[0]) {
          const first = await apiJson<Conversation>(`conversations/${items[0].id}`);
          setActive(first);
          setMessages(first.messages);
        }
      } catch (error_) {
        setError(error_ instanceof Error ? error_.message : "Could not connect to Talos.");
      } finally {
        setLoading(false);
      }
    })();
  }, [refreshConversations]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: streaming ? "smooth" : "auto" });
  }, [messages, streaming, why.reports]);

  useEffect(() => {
    if (loading || streaming || pendingInput || why.active || why.busy) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void apiJson<ContextEstimate>("context/estimate", {
        method: "POST",
        body: JSON.stringify({ draft: prompt, conversation_id: active?.id ?? null }),
        signal: controller.signal,
      }).then(setContextEstimate).catch(() => {
        if (!controller.signal.aborted) setContextEstimate(null);
      });
    }, 350);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [active?.id, loading, messages.length, pendingInput, prompt, streaming, why.active, why.busy]);

  const refreshEvaluations = useCallback(async () => {
    const [configurationValue, datasetValue, runValue] = await Promise.all([
      apiJson<{ configurations: EvaluationConfiguration[] }>("evaluation-configurations"),
      apiJson<{ datasets: EvaluationDataset[] }>("evaluation-datasets?limit=50"),
      apiJson<{ runs: EvaluationRun[] }>("evaluation-runs?limit=50"),
    ]);
    setEvaluationConfigurations(configurationValue.configurations);
    setEvaluationDatasets(datasetValue.datasets);
    setEvaluationRuns(runValue.runs);
    setSelectedDataset((current) => current || datasetValue.datasets[0]?.id || "");
    setBaselineConfiguration(
      (current) => current || configurationValue.configurations[1]?.hash || "",
    );
    setCandidateConfiguration(
      (current) => current || configurationValue.configurations[0]?.hash || "",
    );
  }, []);

  useEffect(() => {
    if (!settingsOpen || settingsSection !== "evaluations") return;
    let activeRequest = true;
    let timer: number | undefined;
    const refresh = async () => {
      try {
        await refreshEvaluations();
        if (activeRequest) setEvaluationError(null);
      } catch (error_) {
        if (activeRequest) {
          setEvaluationError(
            error_ instanceof Error ? error_.message : "Could not load evaluation data.",
          );
        }
      } finally {
        if (activeRequest) setEvaluationLoading(false);
      }
      if (activeRequest) timer = window.setTimeout(refresh, 3000);
    };
    void refresh();
    return () => {
      activeRequest = false;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [refreshEvaluations, settingsOpen, settingsSection]);

  async function createEvaluationDataset(event: SyntheticEvent<HTMLFormElement, SubmitEvent>) {
    event.preventDefault();
    setEvaluationSubmitting(true);
    setEvaluationError(null);
    try {
      const dataset = await apiJson<EvaluationDataset>("evaluation-datasets", {
        method: "POST",
        body: JSON.stringify({
          name: datasetName,
          version: Number(datasetVersion),
          cases: [{ input: datasetInput, expected_output: datasetExpected }],
        }),
      });
      setDatasetName("");
      setDatasetInput("");
      setDatasetExpected("");
      setSelectedDataset(dataset.id);
      await refreshEvaluations();
    } catch (error_) {
      setEvaluationError(
        error_ instanceof Error ? error_.message : "Could not create the evaluation dataset.",
      );
    } finally {
      setEvaluationSubmitting(false);
    }
  }

  async function createEvaluationRun(event: SyntheticEvent<HTMLFormElement, SubmitEvent>) {
    event.preventDefault();
    setEvaluationSubmitting(true);
    setEvaluationError(null);
    try {
      await apiJson<EvaluationRun>("evaluation-runs", {
        method: "POST",
        headers: { "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({
          dataset_id: selectedDataset,
          baseline_configuration_hash: baselineConfiguration,
          candidate_configuration_hash: candidateConfiguration,
          seed: 0,
          gates: {
            minimum_candidate_pass_rate: 0,
            maximum_pass_rate_drop: 0,
            maximum_candidate_failure_rate: 0,
            maximum_candidate_p95_latency_ms: 30000,
          },
        }),
      });
      await refreshEvaluations();
    } catch (error_) {
      setEvaluationError(
        error_ instanceof Error ? error_.message : "Could not start the evaluation run.",
      );
    } finally {
      setEvaluationSubmitting(false);
    }
  }

  async function cancelEvaluationRun(runIdToCancel: string) {
    setEvaluationSubmitting(true);
    setEvaluationError(null);
    try {
      await apiJson<EvaluationRun>(`evaluation-runs/${runIdToCancel}/cancel`, {
        method: "POST",
      });
      await refreshEvaluations();
    } catch (error_) {
      setEvaluationError(
        error_ instanceof Error ? error_.message : "Could not cancel the evaluation run.",
      );
    } finally {
      setEvaluationSubmitting(false);
    }
  }

  async function selectConversation(conversation: Conversation) {
    if (runningRef.current || why.busy) return;
    try {
      cancelQueuedEdit();
      why.remove();
      setError(null);
      setActive(conversation);
      setMessages(conversation.messages);
      if (!why.active) setAttachment(null);
      setUploadStatus(null);
      setNavigationOpen(false);
      const current = await apiJson<Conversation>(`conversations/${conversation.id}`);
      setActive(current);
      setMessages(current.messages);
    } catch (error_) {
      setError(error_ instanceof Error ? error_.message : "Could not open this conversation.");
    }
  }

  async function handleNewConversation() {
    if (why.busy || runningRef.current) return;
    try {
      cancelQueuedEdit();
      await newConversation();
    } catch (error_) {
      setError(error_ instanceof Error ? error_.message : "Could not create a conversation.");
    }
  }

  async function changeModel(identifier: string) {
    if (streaming || modelChanging || uploading || why.active || why.busy || attachment) return;
    setModelChanging(true);
    speech.cancel();
    try {
      await newConversation(identifier);
      setUploadStatus("Model selected for a new chat. Your previous conversation is saved.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not select this model. Your current chat is unchanged.");
    } finally { setModelChanging(false); }
  }

  async function newConversation(modelProfile?: string): Promise<Conversation> {
    const requestedModel = modelProfile || active?.model_profile_id || selectedModel || models?.default_model_id;
    const created = await apiJson<Omit<Conversation, "messages">>("conversations", {
      method: "POST",
      body: JSON.stringify({ model_profile_id: requestedModel || null }),
    });
    const conversation: Conversation = { ...created, messages: [] };
    why.remove();
    setActive(conversation);
    setSelectedModel(conversation.model_profile_id || requestedModel || "");
    setMessages([]);
    if (!why.active) setAttachment(null);
    setUploadStatus(null);
    setUsage(null);
    setError(null);
    setNavigationOpen(false);
    setConversations((current) => [conversation, ...current]);
    promptRef.current?.focus();
    return conversation;
  }

  async function selectDocument(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || uploading || why.active || why.busy) return;
    const dot = file.name.lastIndexOf(".");
    const extension = dot >= 0 ? file.name.slice(dot).toLowerCase() : "";
    if (!allowedExtensions.length || !maxSourceBytes) {
      setError("RAG upload limits are unavailable. Reload the workspace and try again.");
      return;
    }
    if (!allowedExtensions.includes(extension)) {
      setError(`Unsupported document type. Allowed: ${allowedExtensions.join(", ")}.`);
      return;
    }
    if (file.size > maxSourceBytes) {
      setError(`Document exceeds the configured ${maxSourceBytes.toLocaleString()} byte limit.`);
      return;
    }

    setError(null);
    setUploadStatus(null);
    const isPdf = extension === ".pdf";
    let previewText: string | null = null;
    try {
      previewText = isPdf ? null : (await file.text()).slice(0, 200_000);
    } catch {
      setError("The selected document could not be read.");
      return;
    }
    setAttachment({
      file,
      sourceId: null,
      name: file.name,
      extension,
      sizeBytes: file.size,
      previewText,
      previewUrl: isPdf ? URL.createObjectURL(file) : null,
      previewTruncated: !isPdf && file.size > new Blob([previewText ?? ""]).size,
      indexed: false,
    });
  }

  async function indexAttachment(file: File, conversationId: string): Promise<string> {
    setUploading(true);
    setUploadStatus(`Uploading ${file.name}...`);
    try {
      const created = await apiJson<KnowledgeJobCreated>("knowledge", {
        method: "POST",
        headers: { "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({
          name: file.name,
          content: await knowledgeContent(file),
          conversation_id: conversationId,
        }),
      });
      for (let attempt = 0; attempt < 120; attempt += 1) {
        const job = await apiJson<KnowledgeJobStatus>(`knowledge/jobs/${created.job_id}`);
        if (job.state === "completed") {
          if (!job.source_id) throw new Error("Document indexing completed without a source reference.");
          setUploadStatus(`${file.name} is indexed and ready for cited answers.`);
          return job.source_id;
        }
        if (job.state === "failed" || job.state === "cancelled") {
          throw new Error(job.error_code ? `Document indexing failed (${job.error_code}).` : "Document indexing did not complete.");
        }
        setUploadStatus(job.state === "processing" ? `Indexing ${file.name}...` : `${file.name} is queued for indexing...`);
        await wait(750);
      }
      throw new Error("Document indexing is taking longer than expected. Check knowledge jobs later.");
    } catch (error_) {
      setUploadStatus(null);
      throw error_;
    } finally {
      setUploading(false);
    }
  }

  async function openMessageAttachment(sourceId: string) {
    if (!active) return;
    try {
      setError(null);
      const preview = await apiJson<KnowledgePreview>(
        `knowledge/${encodeURIComponent(sourceId)}/preview?conversation_id=${encodeURIComponent(active.id)}`,
      );
      const dot = preview.name.lastIndexOf(".");
      setPreviewAttachment({
        sourceId: preview.source_id,
        name: preview.name,
        extension: dot >= 0 ? preview.name.slice(dot).toLowerCase() : "",
        sizeBytes: null,
        previewText: preview.content,
        previewUrl: null,
        previewTruncated: preview.truncated,
      });
    } catch (error_) {
      setError(error_ instanceof Error ? error_.message : "The document preview could not be loaded.");
    }
  }
  function applyRuntimeEvent(event: RuntimeEvent, assistantId: string) {
    setRunId(event.run_id);
    if (event.type === "run.steering_applied") {
      const item = queueStore.current[event.conversation_id]?.find(({ id }) => id === event.payload.message_id);
      if (item) {
        updateQueue(event.conversation_id, (entries) => entries.filter(({ id }) => id !== item.id));
        setMessages((current) => current.flatMap((message) => message.id === assistantId
          ? [{ id: item.id, role: "user" as const, content: item.text, created_at: event.occurred_at, attachments: [] }, message]
          : [message]));
      }
    }
    if (event.type === "tool.completed" || event.type === "tool.failed") {
      const name = event.payload.name;
      if (typeof name === "string" && name) {
        const status = event.type === "tool.completed" ? "completed" as const : "failed" as const;
        setMessages((current) => current.map((message) => message.id === assistantId
          ? { ...message, run_id: event.run_id, tool_usages: [...(message.tool_usages ?? []).filter((tool) => tool.name !== name || tool.status !== status), { name, status }] } : message));
      }
    }
    if (event.type === "memory.compacting") {
      setMessages((current) => current.some((message) => message.id === `compaction-${event.run_id}`)
        ? current
        : [...current, { id: `compaction-${event.run_id}`, role: "notice", content: "Context automatically compacted", created_at: event.occurred_at, attachments: [], pending: true }]);
    } else if (event.type === "memory.summary_created") {
      setMessages((current) => current.map((message) => message.id === `compaction-${event.run_id}` ? { ...message, pending: false } : message));
    } else if (event.type === "response.delta") {
      const delta = typeof event.payload.text === "string" ? event.payload.text : "";
      setMessages((current) =>
        current.map((message) =>
          message.id === assistantId
            ? { ...message, content: message.content + delta, pending: true }
            : message,
        ),
      );
    } else if (event.type === "response.completed") {
      const eventUsage = event.payload.usage as
        | { input_tokens?: number; output_tokens?: number }
        | undefined;
      setUsage({
        input: Number(eventUsage?.input_tokens ?? 0),
        output: Number(eventUsage?.output_tokens ?? 0),
      });
      setMessages((current) =>
        current.map((message) =>
          message.id === assistantId ? { ...message, pending: false } : message,
        ),
      );
    } else if (event.type === "run.failed") {
      setError(
        typeof event.payload.message === "string"
          ? event.payload.message
          : "The Talos run failed. Try again.",
      );
    } else if (event.type === "run.cancelled") {
      setError("Generation stopped. Your conversation is still available.");
    }
  }

  function updateQueue(key: string, update: (entries: QueuedMessage[]) => QueuedMessage[]) {
    queueStore.current = { ...queueStore.current, [key]: update(queueStore.current[key] ?? []) };
    setQueueView(queueStore.current);
  }

  function editQueuedMessage(message: QueuedMessage) {
    const current = queueStore.current[active?.id ?? ""]?.find((item) => item.id === message.id);
    if (!current || current.sending || current.steeringRun || editRef.current || pendingInput || why.active || why.busy) return;
    editRef.current = { id: message.id, draft: prompt };
    setEditingQueued(message.id);
    setPrompt(current.text);
    promptRef.current?.focus();
  }

  function cancelQueuedEdit() {
    if (!editRef.current) return;
    setPrompt(editRef.current.draft);
    editRef.current = null;
    setEditingQueued(null);
    promptRef.current?.focus();
  }

  function cancelEditingAndContinue() {
    cancelQueuedEdit();
    if (active && !runningRef.current && waitingForEdit.current === active.id) void runQueuedMessages(active);
  }

  function beginRun() {
    if (runningRef.current) return false;
    runningRef.current = true;
    stopRequested.current = false;
    speech.cancel();
    setError(null);
    setStreaming(true);
    setCancelling(false);
    return true;
  }

  function endRun() {
    runningRef.current = false;
    setStreaming(false);
    setCancelling(false);
    setRunId(null);
    promptRef.current?.focus();
  }

  async function sendMessage(event?: SyntheticEvent<HTMLFormElement, SubmitEvent>) {
    event?.preventDefault();
    if (loading) return;
    if (why.active) { await why.send(); return; }
    const input = prompt.trim();
    if (!input || why.busy || modelChanging || pendingInput || (uploading && !runningRef.current)) return;
    const key = active?.id ?? "";
    const editing = editRef.current;
    const entries = queueStore.current[key] ?? [];
    if (editing) {
      updateQueue(key, (queue) => queue.map((item) => item.id === editing.id && item.text !== input
        ? { ...item, id: crypto.randomUUID(), text: input } : item));
      cancelQueuedEdit();
      if (!runningRef.current && active) await runQueuedMessages(active);
      return;
    }
    if (entries.length >= MAX_QUEUED_MESSAGES) return;
    if (runningRef.current || entries.length) {
      updateQueue(key, (queue) => [...queue, { id: crypto.randomUUID(), text: input, repositoryMode: repositoryIntel.active }]);
      setPrompt("");
      if (!runningRef.current && active) await runQueuedMessages(active);
      return;
    }
    if (!beginRun()) return;
    setPrompt("");
    try {
      const current = await runChat(input, active, repositoryIntel.active, attachment);
      if (current) await drainQueue(current);
    } finally {
      endRun();
    }
  }

  async function runQueuedMessages(conversation: Conversation, preferred?: string) {
    if (!beginRun()) return;
    try { await drainQueue(conversation, preferred); }
    finally { endRun(); }
  }

  async function drainQueue(conversation: Conversation, preferred?: string) {
    let current: Conversation | null = conversation;
    waitingForEdit.current = null;
    while (current && !current.pending_input && !stopRequested.current) {
      const entries = queueStore.current[current.id] ?? [];
      const next: QueuedMessage | undefined = preferred ? entries.find((item) => item.id === preferred) : entries[0];
      preferred = undefined;
      if (!next) return;
      if (editRef.current?.id === next.id) {
        waitingForEdit.current = current.id;
        return;
      }
      current = await runChat(next.text, current, next.repositoryMode, null, next.id);
    }
  }

  function releaseSteering(conversationId: string, targetRun: string) {
    updateQueue(conversationId, (queue) => queue.map((item) => item.steeringRun === targetRun
      ? { ...item, steeringRun: undefined } : item));
  }

  async function steerQueuedMessage(message: QueuedMessage) {
    if (!active || pendingInput || why.active || why.busy) return;
    const current = queueStore.current[active.id]?.find((item) => item.id === message.id);
    if (!current || current.sending || current.steeringRun || editRef.current?.id === current.id) return;
    if (!runningRef.current) { await runQueuedMessages(active, current.id); return; }
    if (!runId || cancelling) return;
    updateQueue(active.id, (queue) => queue.map((item) => item.id === current.id ? { ...item, steeringRun: runId } : item));
    try {
      const result = await apiJson<{ accepted: boolean }>(`runs/${runId}/steer`, {
        method: "POST", body: JSON.stringify({ id: current.id, input: current.text }),
      });
      if (!result.accepted) {
        updateQueue(active.id, (queue) => queue.map((item) => item.id === current.id && item.steeringRun === runId
          ? { ...item, steeringRun: undefined } : item));
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The message is still queued.");
    }
  }

  async function runChat(
    originalInput: string, initialConversation: Conversation | null, repositoryMode: boolean,
    attachmentToSend: SelectedAttachment | null, queuedId?: string,
  ): Promise<Conversation | null> {
    let input = originalInput;
    let conversation = initialConversation;
    let attachmentSourceId = attachmentToSend?.sourceId ?? null;
    let optimisticUserId: string | null = null;
    let assistantId: string | null = null;
    let roundRunId: string | null = null;
    let paused = false;
    try {
      if (!conversation) {
        conversation = await newConversation();
        const unsaved = queueStore.current[""] ?? [];
        if (unsaved.length) {
          updateQueue(conversation.id, () => unsaved);
          updateQueue("", () => []);
        }
      }
      const conversationId = conversation.id;
      if (queuedId) updateQueue(conversationId, (queue) => queue.map((item) => item.id === queuedId ? { ...item, sending: true } : item));
      if (repositoryMode) input = await repositoryIntel.prepare(input, conversation.id);
      if (attachmentToSend && !attachmentToSend.indexed) {
        attachmentSourceId = await indexAttachment(attachmentToSend.file, conversation.id);
        setAttachment((current) => current ? { ...current, indexed: true, sourceId: attachmentSourceId } : current);
      }
      const messageAttachments = attachmentToSend && attachmentSourceId
        ? [{ source_id: attachmentSourceId, name: attachmentToSend.name }]
        : [];
      const optimistic = optimisticMessages(input, messageAttachments);
      optimisticUserId = optimistic.userId;
      assistantId = optimistic.assistantId;
      setMessages((current) => [...current, ...optimistic.messages]);

      const response = await fetch("/api/talos/chat/stream", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": queuedId ?? crypto.randomUUID(),
        },
        body: JSON.stringify({ input, conversation_id: conversation.id, attachments: messageAttachments, repository_mode: repositoryMode, human_input: true }),
      });
      const stream = await consumeChatStream(
        response,
        (runtimeEvent) => {
          if (runtimeEvent.type === "run.started") {
            roundRunId = runtimeEvent.run_id;
            if (queuedId) updateQueue(conversationId, (queue) => queue.filter((item) => item.id !== queuedId));
          }
          applyRuntimeEvent(runtimeEvent, optimistic.assistantId);
        },
      );
      if (stream.pending) {
        paused = true;
        const pending = stream.pending;
        setActive((current) => current ? { ...current, pending_input: pending } : current);
        setMessages((current) => current
          .filter((item) => item.id !== assistantId)
          .map((item) => item.id === optimisticUserId ? { ...item, pending: false } : item));
        if (attachmentToSend) setAttachment(null);
        return null;
      }
      if (!stream.completed || stream.failure) {
        throw new Error(stream.failure ?? "The response stream ended before Talos completed the message.");
      }
      await refreshConversations();
      const current = await apiJson<Conversation>(`conversations/${conversation.id}`);
      setActive(current);
      setMessages(current.messages);
      if (attachmentToSend) setAttachment(null);
      return current;
    } catch (error_) {
      const message = error_ instanceof Error ? error_.message : "The request could not be completed.";
      setError(message);
      if (!queuedId && !editRef.current) setPrompt((draft) => draft || originalInput);
      setMessages((current) =>
        current
          .filter((item) => item.id !== assistantId)
          .map((item) =>
            item.id === optimisticUserId
              ? { ...item, failed: true, pending: false }
              : item,
          ),
      );
      return null;
    } finally {
      if (!paused && conversation && roundRunId) releaseSteering(conversation.id, roundRunId);
      if (queuedId && conversation && !roundRunId) {
        updateQueue(conversation.id, (queue) => queue.map((item) => item.id === queuedId ? { ...item, sending: false } : item));
      }
      setRunId(null);
    }
  }

  async function resumeHumanInput(answer: HumanAnswer) {
    if (!active || !pendingInput || !beginRun()) return;
    const conversationId = active.id;
    const assistantId = `streaming-assistant-${crypto.randomUUID()}`;
    setMessages((current) => [...current, {
      id: assistantId, role: "assistant", content: "", created_at: new Date().toISOString(),
      attachments: [], pending: true,
    }]);
    try {
      const response = await fetch(`/api/talos/runs/${pendingInput.run_id}/resume`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: pendingInput.id, ...answer }),
      });
      if (response.status === 409) {
        const current = await apiJson<Conversation>(`conversations/${conversationId}`);
        if (!current.pending_input) releaseSteering(conversationId, pendingInput.run_id);
        setActive(current);
        setMessages(current.messages);
        setError("This question is already answered or unavailable.");
        return;
      }
      const stream = await consumeChatStream(response, (event) => {
        if (event.type === "run.resumed") {
          setActive((current) => current ? { ...current, pending_input: null } : current);
        }
        applyRuntimeEvent(event, assistantId);
      });
      if (stream.pending) {
        const pending = stream.pending;
        setActive((current) => current ? { ...current, pending_input: pending } : current);
        setMessages((current) => current.filter((item) => item.id !== assistantId));
        return;
      }
      const current = await apiJson<Conversation>(`conversations/${conversationId}`);
      releaseSteering(conversationId, pendingInput.run_id);
      setActive(current);
      setMessages(current.messages);
      if (!stream.completed) setError(stream.failure ?? "The response ended before Talos finished.");
      await refreshConversations();
      if (stream.completed && !stream.failure) await drainQueue(current);
    } catch (reason) {
      setMessages((current) => current.filter((item) => item.id !== assistantId));
      setError(reason instanceof Error ? reason.message : "The answer could not be sent.");
    } finally {
      endRun();
    }
  }

  async function cancelRun() {
    if (!runId || cancelling) return;
    stopRequested.current = true;
    setCancelling(true);
    try {
      await apiJson(`runs/${runId}/cancel`, { method: "POST" });
    } catch (error_) {
      setError(error_ instanceof Error ? error_.message : "Cancellation failed.");
      setCancelling(false);
      stopRequested.current = false;
    }
  }

  function handlePromptKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Escape" && editRef.current) {
      event.preventDefault();
      cancelEditingAndContinue();
      return;
    }
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void sendMessage();
    }
  }

  function addGuardrailItem(kind: "keyword" | "profanity" | "secret") {
    let draft = secretDraft;
    if (kind === "keyword") draft = keywordDraft;
    if (kind === "profanity") draft = profanityDraft;
    const value = draft.trim();
    if (!value || !guardrails) return;
    if (kind === "keyword") {
      if (!guardrails.custom_keywords.some((item) => item.toLowerCase() === value.toLowerCase())) {
        setGuardrails({ ...guardrails, custom_keywords: [...guardrails.custom_keywords, value] });
      }
      setKeywordDraft("");
    } else if (kind === "profanity") {
      if (!guardrails.custom_profanity.some((item) => item.toLowerCase() === value.toLowerCase())) {
        setGuardrails({ ...guardrails, custom_profanity: [...guardrails.custom_profanity, value] });
      }
      setProfanityDraft("");
    } else {
      setPendingSecrets((current) => [...current, value]);
      setSecretDraft("");
    }
    setSettingsStatus(null);
  }

  async function saveGuardrails(event: SyntheticEvent<HTMLFormElement, SubmitEvent>) {
    event.preventDefault();
    if (!guardrails || settingsSaving) return;
    setSettingsSaving(true);
    setSettingsStatus(null);
    try {
      const updated = await apiJson<GuardrailSettings>("guardrails", {
        method: "PATCH",
        body: JSON.stringify({
          block_message: guardrailMessage,
          custom_keywords: guardrails.custom_keywords,
          custom_profanity: guardrails.custom_profanity,
          add_secrets: pendingSecrets,
          remove_secret_ids: removedSecretIds,
        }),
      });
      setGuardrails(updated);
      setGuardrailMessage(updated.block_message);
      setPendingSecrets([]);
      setRemovedSecretIds([]);
      setSettingsStatus("Guardrail settings saved.");
    } catch (error_) {
      setSettingsStatus(
        error_ instanceof Error ? error_.message : "Guardrail settings could not be saved.",
      );
    } finally {
      setSettingsSaving(false);
    }
  }

  async function saveRuntimeFeatures(next: RuntimeFeatureSettings) {
    if (settingsSaving) return;
    const previous = runtimeFeatures;
    setRuntimeFeatures(next);
    setSettingsSaving(true);
    setSettingsStatus(null);
    try {
      const updated = await apiJson<RuntimeFeatureSettings>("runtime-settings", {
        method: "PATCH",
        body: JSON.stringify({ advanced_rag: next.advanced_rag, memory: next.memory }),
      });
      setRuntimeFeatures(updated);
      setAgent((current) => current ? { ...current, configuration_version: updated.configuration_version } : current);
      setConfig(await apiJson<Record<string, unknown>>("config"));
      setSettingsStatus("Runtime settings saved. New conversations use this configuration.");
    } catch (error_) {
      setRuntimeFeatures(previous);
      setSettingsStatus(error_ instanceof Error ? error_.message : "Runtime settings could not be saved.");
    } finally {
      setSettingsSaving(false);
    }
  }
  function focusSettingsPanel() {
    window.requestAnimationFrame(() => {
      const closeButton = document.getElementById("settings-close");
      closeButton?.focus({ preventScroll: true });
      closeButton?.closest(".settings-panel")?.scrollTo({ top: 0, behavior: "instant" });
    });
  }

  function showSettings(section: SettingsSection, revealNavigation = false) {
    setSettingsSection(section);
    setSettingsOpen(true);
    setNavigationOpen(revealNavigation);
    if (!revealNavigation) focusSettingsPanel();
  }

  function selectSettingsSection(section: SettingsSection) {
    setSettingsSection(section);
    if (section === "evaluations") setEvaluationLoading(true);
    setNavigationOpen(false);
    focusSettingsPanel();
  }

  function closeSettings() {
    setSettingsOpen(false);
    setNavigationOpen(false);
    window.requestAnimationFrame(() => promptRef.current?.focus());
  }

  function toggleSettings() {
    if (settingsOpen) {
      closeSettings();
    } else {
      showSettings("tools", true);
    }
  }
  return (
    <div className="workspace">
      {mobileNavigationOpen && <button
        aria-label="Close conversation navigation"
        className="mobile-scrim is-visible"
        onClick={() => setNavigationOpen(false)}
        type="button"
      />}
      <WorkspaceSidebar
        activeId={active?.id}
        conversations={conversations}
        loading={loading}
        modal={mobileNavigationOpen}
        navigationOpen={navigationOpen}
        onConversationSelect={selectConversation}
        onNavigationClose={() => setNavigationOpen(false)}
        onNewConversation={handleNewConversation}
        onSettingsSectionSelect={selectSettingsSection}
        onSettingsToggle={toggleSettings}
        settingsOpen={settingsOpen}
        settingsSection={settingsSection}
        streaming={streaming}
      />

      <main className="main-panel" hidden={settingsOpen} inert={mobileNavigationOpen} id={settingsOpen ? undefined : "conversation"}>
        <WorkspaceTopbar active={active} agent={agent} onNavigationOpen={() => setNavigationOpen(true)} onSettingsOpen={() => showSettings("tools", true)} onThemeToggle={toggleTheme} theme={theme} />

        <section aria-busy={streaming} className="conversation">
          <p aria-live="polite" className="sr-only">{streaming ? "Talos is responding." : ""}</p>
          <ConversationContent whyReports={why.reports} agent={agent} endRef={endRef} loading={loading} messages={messages} onAttachmentOpen={(sourceId) => void openMessageAttachment(sourceId)} onSuggestion={setPrompt} streaming={streaming} usage={usage} />
        </section>

        <QueuedMessageList messages={queuedMessages} editing={editingQueued ?? undefined}
          locked={!!pendingInput || why.active || why.busy || modelChanging} canSteer={!streaming || (!!runId && !cancelling)}
          onEdit={editQueuedMessage} onSteer={(message) => void steerQueuedMessage(message)} />
        {pendingInput
          ? <HumanInputCard key={pendingInput.id} pending={pendingInput} busy={streaming} error={error} onAnswer={(answer) => void resumeHumanInput(answer)} />
          : <Composer repositoryIntel={repositoryIntel} models={models} selectedModel={active?.model_profile_id || selectedModel || models?.default_model_id || ""} modelChanging={modelChanging} onModelChange={(id) => void changeModel(id)} why={why} allowedExtensions={allowedExtensions} attachment={attachment} cancelling={cancelling} contextEstimate={contextEstimate} editingQueued={!!editingQueued} loading={loading} queueFull={queuedMessages.length >= MAX_QUEUED_MESSAGES} error={error} fileRef={fileRef} onAttachmentOpen={() => attachment && setPreviewAttachment(attachment)} onAttachmentRemove={() => setAttachment(null)} onCancel={() => void cancelRun()} onCancelQueuedEdit={cancelEditingAndContinue} onDismissError={() => setError(null)} onDocumentSelect={(event) => void selectDocument(event)} onPromptChange={(value) => { if (!whyInputLocked.current) setPrompt(value); }} onPromptKeyDown={handlePromptKeyDown} onSubmit={(event) => void sendMessage(event)} prompt={prompt} promptRef={promptRef} runId={runId} speech={speech} streaming={streaming} uploading={uploading} uploadStatus={uploadStatus} />}
      </main>

      <main
        id={settingsOpen ? "conversation" : undefined}
        inert={mobileNavigationOpen}
        aria-label="Settings"
        className={`settings-panel ${settingsOpen ? "is-open" : ""}`}
        hidden={!settingsOpen}
      >
        <div className="settings-heading">
          <button
            aria-label="Close settings"
            title="Close settings"
            className="icon-button"
            id="settings-close"
            onClick={closeSettings}
            type="button"
          >
            <CloseIcon />
          </button>
        </div>
        <RuntimeSettings active={settingsOpen && settingsSection === "runtime"} agent={agent} config={config} models={models} onModelsChange={setModels} />
        <RuntimeFeaturePanels features={runtimeFeatures} onSave={(next) => void saveRuntimeFeatures(next)} saving={settingsSaving} section={settingsSection} status={settingsStatus} />
        {settingsOpen && settingsSection === "debug" && <DebugSettings />}
        {settingsOpen && (settingsSection === "tools" || settingsSection === "skills") && <ExtensionSettings key={settingsSection} section={settingsSection} />}
        <AppearanceSettings hidden={settingsSection !== "appearance"} theme={theme} skin={skin} onThemeChange={setTheme} onSkinChange={setSkin} />
        <section className="settings-view monitoring-view" hidden={settingsSection !== "monitoring"}>
          {settingsOpen && settingsSection === "monitoring" && <div className="monitoring-dashboard-current"><MonitoringDashboard refreshKey={runId} /></div>}
        </section>
        {settingsOpen && settingsSection === "traces" && <TraceInspector />}
        <section className="settings-view evaluation-view" hidden={settingsSection !== "evaluations"}>
          <div aria-label="Evaluation views" className="evaluation-tabs" role="tablist">
            <button aria-selected={evaluationTab === "run"} onClick={() => setEvaluationTab("run")} role="tab" type="button">Run evaluation</button>
            <button aria-selected={evaluationTab === "history"} onClick={() => setEvaluationTab("history")} role="tab" type="button">History</button>
          </div>
          {evaluationLoading && <output className="monitoring-empty">Loading evaluation data...</output>}
          {evaluationError && <p className="settings-status" role="alert">{evaluationError}</p>}

          <div className="evaluation-actions" hidden={evaluationTab !== "run"}>
            <form className="evaluation-form" onSubmit={(event) => void createEvaluationDataset(event)}>
              <div><span>Step 1</span><h4>Create a versioned dataset</h4></div>
              <label htmlFor="evaluation-dataset-name">Dataset name</label>
              <input id="evaluation-dataset-name" maxLength={200} onChange={(event) => setDatasetName(event.target.value)} required value={datasetName} />
              <label htmlFor="evaluation-dataset-version">Version</label>
              <input id="evaluation-dataset-version" min="1" onChange={(event) => setDatasetVersion(event.target.value)} required type="number" value={datasetVersion} />
              <label htmlFor="evaluation-input">Case input</label>
              <textarea id="evaluation-input" maxLength={4000} onChange={(event) => setDatasetInput(event.target.value)} required rows={3} value={datasetInput} />
              <label htmlFor="evaluation-expected">Expected answer</label>
              <textarea id="evaluation-expected" maxLength={4000} onChange={(event) => setDatasetExpected(event.target.value)} required rows={3} value={datasetExpected} />
              <button className="save-settings-button" disabled={evaluationSubmitting} type="submit">
                {evaluationSubmitting ? "Saving…" : "Save dataset"}
              </button>
            </form>

            <form className="evaluation-form" onSubmit={(event) => void createEvaluationRun(event)}>
              <div><span>Step 2</span><h4>Run a paired comparison</h4></div>
              <label htmlFor="evaluation-dataset">Dataset</label>
              <select id="evaluation-dataset" onChange={(event) => setSelectedDataset(event.target.value)} required value={selectedDataset}>
                <option value="">Select a dataset</option>
                {evaluationDatasets.map((dataset) => <option key={dataset.id} value={dataset.id}>{dataset.name} v{dataset.version} Ã‚Â· {dataset.case_count} cases</option>)}
              </select>
              <label htmlFor="evaluation-baseline">Baseline configuration</label>
              <select id="evaluation-baseline" onChange={(event) => setBaselineConfiguration(event.target.value)} required value={baselineConfiguration}>
                <option value="">Select baseline</option>
                {evaluationConfigurations.map((item) => <option key={item.hash} value={item.hash}>v{item.version} Ã‚Â· {item.model} Ã‚Â· {item.hash.slice(0, 8)}</option>)}
              </select>
              <label htmlFor="evaluation-candidate">Candidate configuration</label>
              <select id="evaluation-candidate" onChange={(event) => setCandidateConfiguration(event.target.value)} required value={candidateConfiguration}>
                <option value="">Select candidate</option>
                {evaluationConfigurations.map((item) => <option key={item.hash} value={item.hash}>v{item.version} Ã‚Â· {item.model} Ã‚Â· {item.hash.slice(0, 8)}</option>)}
              </select>
              <button className="save-settings-button" disabled={evaluationSubmitting || evaluationConfigurations.length < 2 || baselineConfiguration === candidateConfiguration} type="submit">
                {evaluationSubmitting ? "Starting…" : "Run comparison"}
              </button>
            </form>
          </div>

          <section aria-labelledby="evaluation-history-title" className="evaluation-history evaluation-history-legacy" hidden>
            <div className="monitoring-card-heading">
              <div><span>Same dataset, paired outcomes</span><h3 id="evaluation-history-title">Evaluation history</h3></div>
              <strong>{evaluationRuns.length} runs</strong>
            </div>
            {evaluationRuns.length === 0 && !evaluationLoading ? <p className="monitoring-empty">Create a dataset and run the first comparison.</p> : (
              <div className="evaluation-run-list">
                {evaluationRuns.map((run) => (
                  <details className="evaluation-run" key={run.id}>
                    <summary>
                      <span><strong>{run.state}</strong><small>{run.id.slice(0, 8)} Ã‚Â· {run.result_count} results</small></span>
                      <span className={run.summary?.gate.passed ? "gate-pass" : "gate-neutral"}>{evaluationGateStatus(run)}</span>
                    </summary>
                    <dl className="trace-facts">
                      <div><dt>Evaluator</dt><dd>{run.evaluator_version}</dd></div>
                      <div><dt>Seed</dt><dd>{run.seed}</dd></div>
                      <div><dt>Changed fields</dt><dd>{run.changed_fields.length}</dd></div>
                      <div><dt>Attempts</dt><dd>{run.attempt_count}</dd></div>
                    </dl>
                    {run.summary && (
                      <div className="evaluation-comparison">
                        {(["baseline", "candidate"] as const).map((variant) => {
                          const result = run.summary?.[variant];
                          if (!result) return null;
                          return <article key={variant}>
                            <div><strong>{variant}</strong><span>{Math.round(result.pass_rate * 100)}% passed</span></div>
                            <div aria-label={`${variant} pass rate ${Math.round(result.pass_rate * 100)} percent`} className="evaluation-meter"><i style={{ width: `${Math.round(result.pass_rate * 100)}%` }} /></div>
                            <small>P95 {result.p95_latency_ms.toLocaleString()} ms Ã‚Â· {(result.input_tokens + result.output_tokens).toLocaleString()} tokens</small>
                          </article>;
                        })}
                        <p className="evaluation-delta">Candidate pass-rate change: {(run.summary.pass_rate_delta * 100).toFixed(1)} percentage points.</p>
                        {!run.summary.gate.passed && <p className="trace-error">Gate reasons: {run.summary.gate.reasons.join(", ").replaceAll("_", " ")}</p>}
                      </div>
                    )}
                    {(run.state === "pending" || run.state === "processing") && (
                      <button className="evaluation-cancel" disabled={evaluationSubmitting} onClick={() => void cancelEvaluationRun(run.id)} type="button">Cancel run</button>
                    )}
                    {run.error_code && <p className="trace-error">{run.error_code.replaceAll("_", " ")}</p>}
                    <details className="config-details"><summary>Controlled configuration differences</summary><ul>{run.changed_fields.map((field) => <li key={field}>{field}</li>)}</ul></details>
                  </details>
                ))}
              </div>
            )}
          </section>
          {evaluationTab === "history" && <EvaluationHistory runs={evaluationRuns} />}
        </section>
        <form className="settings-view guardrail-settings" hidden={settingsSection !== "guardrails"} onSubmit={(event) => void saveGuardrails(event)}>
          <label htmlFor="guardrail-message">Blocker message</label>
          <textarea
            id="guardrail-message"
            maxLength={800}
            onChange={(event) => {
              setGuardrailMessage(event.target.value);
              setSettingsStatus(null);
            }}
            required
            rows={3}
            value={guardrailMessage}
          />

          <GuardrailAdder
            draft={keywordDraft}
            id="guardrail-keyword"
            items={guardrails?.custom_keywords ?? []}
            label="Custom blocked keywords"
            onAdd={() => addGuardrailItem("keyword")}
            onChange={setKeywordDraft}
            onRemove={(value) =>
              guardrails &&
              setGuardrails({
                ...guardrails,
                custom_keywords: guardrails.custom_keywords.filter((item) => item !== value),
              })
            }
            placeholder="e.g. Why"
          />

          <section className="guardrail-group" aria-labelledby="secrets-heading">
            <div className="guardrail-group-title">
              <div>
                <h4 id="secrets-heading">Secrets masking</h4>
                <p>Passwords, API keys, tokens, private keys, and PII are always blocked.</p>
              </div>
            </div>
            <div className="adder-row">
              <label className="sr-only" htmlFor="guardrail-secret">Add a secret value</label>
              <input
                autoComplete="off"
                id="guardrail-secret"
                onChange={(event) => setSecretDraft(event.target.value)}
                placeholder="Add another secret value"
                type="password"
                value={secretDraft}
              />
              <button
                aria-label="Add custom secret"
                className="add-rule-button"
                disabled={!secretDraft.trim()}
                onClick={() => addGuardrailItem("secret")}
                type="button"
              >
                <PlusIcon />
              </button>
            </div>
            <div className="rule-chips">
              {guardrails?.custom_secrets.map((item) => (
                <span className="rule-chip" key={item.id}>
                  {item.fingerprint}
                  <button
                    aria-label={`Remove custom secret ${item.fingerprint}`}
                    onClick={() => {
                      setRemovedSecretIds((current) => [...current, item.id]);
                      setGuardrails({
                        ...guardrails,
                        custom_secrets: guardrails.custom_secrets.filter(
                          (secret) => secret.id !== item.id,
                        ),
                      });
                    }}
                    type="button"
                  >
                    <CloseIcon />
                  </button>
                </span>
              ))}
              {pendingSecrets.map((value) => (
                <span className="rule-chip" key={value}>Pending secret</span>
              ))}
            </div>
          </section>

          <GuardrailAdder
            draft={profanityDraft}
            id="guardrail-profanity"
            items={guardrails?.custom_profanity ?? []}
            label="Additional profanity"
            onAdd={() => addGuardrailItem("profanity")}
            onChange={setProfanityDraft}
            onRemove={(value) =>
              guardrails &&
              setGuardrails({
                ...guardrails,
                custom_profanity: guardrails.custom_profanity.filter((item) => item !== value),
              })
            }
            placeholder="Add another blocked word"
          />

          <section className="immutable-rules" aria-labelledby="immutable-heading">
            <h4 id="immutable-heading">Non-negotiable protections</h4>
            {(guardrails?.immutable ?? [])
              .filter((item) => !["secrets", "pii", "profanity"].includes(item.id))
              .map((item) => (
                <div className="immutable-rule" key={item.id}>
                  <strong>{item.label}</strong>
                  <span>{item.detail}</span>
                </div>
              ))}
          </section>

          <button className="save-settings-button" disabled={!guardrails || settingsSaving} type="submit">
            {settingsSaving ? "Saving..." : "Save guardrails"}
          </button>
          <p aria-live="polite" className="settings-status">{settingsStatus}</p>
        </form>
      </main>
      {previewAttachment && (
        <AttachmentPreview attachment={previewAttachment} onClose={() => setPreviewAttachment(null)} />
      )}
    </div>
  );
}
