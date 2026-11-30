"use client";

import type { AgentSummary, RuntimeFeatureSettings } from "@/lib/contracts";
import type { SettingsSection } from "@/components/workspace-sidebar";
import { FeatureSettingsPanel } from "./settings-controls";
import { ModelSettings, type ModelCatalog } from "./model-settings";

export function RuntimeSettings({ active, agent, config, models, onModelsChange }: Readonly<{
  active: boolean; agent: AgentSummary | null; config: Record<string, unknown>;
  models: ModelCatalog | null; onModelsChange: (catalog: ModelCatalog) => void;
}>) {
  const model = config.model as Record<string, unknown> | undefined;
  return <section className="settings-view runtime-settings-view" hidden={!active}>
    <dl className="settings-list">
      <div><dt>Agent</dt><dd>{agent?.name ?? "-"}</dd></div>
      <div><dt>Provider</dt><dd>{agent?.provider ?? "-"}</dd></div>
      <div><dt>Model</dt><dd>{agent?.model ?? "-"}</dd></div>
      <div><dt>Pipeline</dt><dd>{agent?.pipeline ?? "-"}</dd></div>
      <div><dt>Current version</dt><dd>v{agent?.configuration_version ?? "-"}</dd></div>
    </dl>
    {active && <ModelSettings catalog={models} onChange={onModelsChange} defaultContext={Number(model?.context_window_tokens) || 8192} defaultOutput={Number(model?.max_output_tokens) || 1024} />}
    <details className="config-details"><summary>Safe resolved configuration</summary><pre>{JSON.stringify(config, null, 2)}</pre></details>
  </section>;
}

type RuntimeFeaturePanelsProps = Readonly<{
  features: RuntimeFeatureSettings | null;
  onSave: (next: RuntimeFeatureSettings) => void;
  saving: boolean;
  section: SettingsSection;
  status: string | null;
}>;

export function RuntimeFeaturePanels({ features, onSave, saving, section, status }: RuntimeFeaturePanelsProps) {
  const advancedOptions = features ? [
    ["Query rewriting", "query_rewriting", features.advanced_rag.query_rewriting],
    ["Query expansion", "query_expansion", features.advanced_rag.query_expansion],
    ["Dense retrieval", "dense_retrieval", features.advanced_rag.dense_retrieval],
    ["Sparse retrieval", "sparse_retrieval", features.advanced_rag.sparse_retrieval],
    ["Reranking", "reranking", features.advanced_rag.reranking],
  ] as const : [];
  const memoryOptions = features ? [
    ["Short-term memory", "short_term", features.memory.short_term],
    ["Summarization", "summarization", features.memory.summarization],
    ["Long-term memory", "long_term", features.memory.long_term],
  ] as const : [];
  return (
    <>
      <FeatureSettingsPanel disabled={saving} enabled={features?.advanced_rag.enabled ?? false} hidden={section !== "rag"} onEnabledChange={(enabled) => features && onSave({ ...features, advanced_rag: { ...features.advanced_rag, enabled } })} options={advancedOptions} onOptionChange={(key, value) => features && onSave({ ...features, advanced_rag: { ...features.advanced_rag, [key]: value } })} title="Advanced RAG" />
      <FeatureSettingsPanel disabled={saving} enabled={features?.memory.enabled ?? false} hidden={section !== "memory"} onEnabledChange={(enabled) => features && onSave({ ...features, memory: { ...features.memory, enabled } })} options={memoryOptions} onOptionChange={(key, value) => features && onSave({ ...features, memory: { ...features.memory, [key]: value } })} title="Memory" />
      {status && (section === "rag" || section === "memory") && <output className="settings-status">{status}</output>}
    </>
  );
}
