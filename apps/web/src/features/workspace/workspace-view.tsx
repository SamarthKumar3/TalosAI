"use client";

import type { ReactNode, RefObject, SyntheticEvent, KeyboardEvent, ChangeEvent } from "react";
import type { AgentSummary, Conversation, ContextEstimate, Message } from "@/lib/contracts";
import { conversationTitle } from "./workspace-utils";
import { WhyChip, WhyMenu, WhyReportCard, type WhyAction, type WhyReport } from "./why-action";
import { AssistantMessage } from "./assistant-message";
import { RepositoryIntelChip, type RepositoryIntelAction } from "./repository-intel";
import { ContextWindowDetails } from "./context-window-details";
import { ThemeToggle } from "@/features/theme/theme-toggle";
import { useTheme } from "@/features/theme/use-theme";
import { ChatModelPicker, type ModelCatalog } from "@/features/settings/model-settings";
import { AttachmentChip, MessageAttachmentCard, type SelectedAttachment } from "@/components/attachment-preview";
import { ResponseLoading } from "@/components/response-loading";
import { useSpeechInput } from "@/components/use-speech-input";
import { MenuIcon, MicrophoneIcon, RedoIcon, SendIcon, SettingsIcon, StopIcon } from "@/components/icons";

export type DraftMessage = Message & { failed?: boolean; pending?: boolean };

type ConversationContentProps = Readonly<{
  whyReports: WhyReport[];
  agent: AgentSummary | null;
  endRef: RefObject<HTMLDivElement | null>;
  loading: boolean;
  messages: DraftMessage[];
  onAttachmentOpen: (sourceId: string) => void;
  onSuggestion: (suggestion: string) => void;
  streaming: boolean;
  usage: { input: number; output: number } | null;
}>;

function messageContent(message: DraftMessage): ReactNode {
  if (!message.content) return message.pending ? <ResponseLoading /> : null;
  return message.role === "assistant"
    ? <AssistantMessage content={message.content} tools={message.tool_usages} />
    : message.content;
}

function ContextCompactionNotice({ message }: Readonly<{ message: DraftMessage }>) {
  const content = <><RedoIcon /><em>{message.pending ? "Compacting context window..." : "Context automatically compacted"}</em></>;
  return message.pending
    ? <output className="context-compaction-notice">{content}</output>
    : <p className="context-compaction-notice">{content}</p>;
}

export function ConversationContent({ whyReports, agent, endRef, loading, messages, onAttachmentOpen, onSuggestion, streaming, usage }: ConversationContentProps) {
  const timeline: { time: string; message?: DraftMessage; report?: WhyReport }[] = [
    ...messages.filter((message) => message.role !== "system").map((message) => ({
      message, time: message.created_at,
    })),
    ...whyReports.map((report) => ({
      report, time: report.submitted_at ?? report.target.created_at,
    })),
  ];
  timeline.sort((a, b) => a.time.localeCompare(b.time));
  if (loading) {
    return <div className="empty-state"><div className="empty-mark loading-mark" aria-hidden="true">T</div><h1>Connecting to Talos</h1><p>Loading your local workspace and conversation history.</p></div>;
  }
  if (messages.length === 0) {
    const suggestions = ["Explain this project architecture", "Help me plan a safe refactor", "Review an API design"];
    return <div className="empty-state"><h1>How can I help?</h1><p>Ask a question or choose a starting point.</p><div className="suggestions" aria-label="Suggested prompts">{suggestions.map((suggestion) => <button key={suggestion} onClick={() => onSuggestion(suggestion)} type="button">{suggestion}</button>)}</div></div>;
  }
  return (
    <div className="message-list">
      {timeline.map(({ message, report }, index) => report ? (
        <WhyReportCard key={`why-${report.target.message_id}-${report.submitted_at ?? index}`} report={report} />
      ) : message && (
        message.role === "notice" ? (
          <ContextCompactionNotice key={message.id} message={message} />
        ) : (
        <article className={`message message-${message.role} ${message.pending ? "is-streaming" : ""} ${message.failed ? "is-failed" : ""}`} key={message.id} id={`message-${message.id}`} tabIndex={-1}>
          <div className="message-author">{message.role === "assistant" ? agent?.name ?? "Talos" : "You"}</div>
          {message.role === "user" && (message.attachments ?? []).map((item) => <MessageAttachmentCard attachment={item} key={item.source_id} onOpen={() => onAttachmentOpen(item.source_id)} />)}
          <div className="message-content">{messageContent(message)}</div>
          {message.failed && <p className="message-failure">Not sent. Your text is restored in the composer so you can retry.</p>}
        </article>
        )
      ))}
      {usage && !streaming && <p className="usage-line">Last response: {usage.input.toLocaleString()} input / {usage.output.toLocaleString()} output tokens</p>}
      <div ref={endRef} />
    </div>
  );
}

function voiceStatus(speech: ReturnType<typeof useSpeechInput>): string {
  if (speech.error) return speech.error;
  if (speech.listening) return "Listening. Select the microphone again to stop.";
  return speech.supported
    ? "Browser voice recognition may use its provider's service; Talos does not store audio."
    : "Voice input is unavailable in this browser; typing still works.";
}

type ComposerProps = Readonly<{
  repositoryIntel: RepositoryIntelAction;
  why: WhyAction;
  contextEstimate: ContextEstimate | null;
  allowedExtensions: string[];
  attachment: SelectedAttachment | null;
  cancelling: boolean;
  error: string | null;
  editingQueued: boolean;
  loading: boolean;
  queueFull: boolean;
  fileRef: RefObject<HTMLInputElement | null>;
  onAttachmentOpen: () => void;
  onAttachmentRemove: () => void;
  onCancel: () => void;
  onCancelQueuedEdit: () => void;
  onDismissError: () => void;
  onDocumentSelect: (event: ChangeEvent<HTMLInputElement>) => void;
  onPromptChange: (value: string) => void;
  onPromptKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  onSubmit: (event: SyntheticEvent<HTMLFormElement, SubmitEvent>) => void;
  prompt: string;
  promptRef: RefObject<HTMLTextAreaElement | null>;
  runId: string | null;
  speech: ReturnType<typeof useSpeechInput>;
  models: ModelCatalog | null;
  selectedModel: string;
  modelChanging: boolean;
  onModelChange: (id: string) => void;
  streaming: boolean;
  uploading: boolean;
  uploadStatus: string | null;
}>;

export function Composer({
  allowedExtensions, attachment, cancelling, contextEstimate, editingQueued, error, fileRef, loading, onAttachmentOpen,
  onAttachmentRemove, onCancel, onCancelQueuedEdit, onDismissError, onDocumentSelect, onPromptChange, queueFull,
  onPromptKeyDown, onSubmit, prompt, promptRef, runId, speech, streaming, uploading,
  uploadStatus, why, models, selectedModel, modelChanging, onModelChange, repositoryIntel,
}: ComposerProps) {
  const unavailable = (uploading && !streaming) || why.busy || modelChanging;
  const inputDisabled = unavailable || why.active;
  const toolsDisabled = inputDisabled || streaming || editingQueued;
  const attachmentsDisabled = toolsDisabled || allowedExtensions.length === 0;
  const sendLabel = editingQueued ? "Save queued message" : streaming ? "Queue message" : "Send message";
  return (
    <div className="composer-wrap">
      {error && <div className="error-banner" role="alert"><span>{error}</span><button onClick={onDismissError} type="button">Dismiss</button></div>}
      {why.error && <p role="alert" className="error-banner">{why.error}</p>}
      {why.busy && <p role="status">Loading execution evidence...</p>}
      <form className="composer" onSubmit={onSubmit} onDrop={(event) => { if (inputDisabled) event.preventDefault(); }} onDragOver={(event) => { if (inputDisabled) event.preventDefault(); }}>
        <label className="sr-only" htmlFor="talos-prompt">Message Talos</label>
        <input accept={allowedExtensions.join(",")} className="sr-only" disabled={attachmentsDisabled} onChange={onDocumentSelect} ref={fileRef} tabIndex={-1} type="file" />
        {editingQueued && <div className="queued-edit"><span>Editing queued message</span><button type="button" onClick={onCancelQueuedEdit}>Cancel</button></div>}
        {why.active && <WhyChip action={why} />}
        {!why.active && repositoryIntel.active && <RepositoryIntelChip action={repositoryIntel} />}
        {!why.active && attachment && <AttachmentChip attachment={attachment} onOpen={onAttachmentOpen} onRemove={onAttachmentRemove} />}
        <div className="composer-input-row"><textarea disabled={inputDisabled} onPaste={(event) => { if (inputDisabled) event.preventDefault(); }} id="talos-prompt" onChange={(event) => onPromptChange(event.target.value)} onKeyDown={onPromptKeyDown} placeholder={repositoryIntel.active ? (repositoryIntel.selected ? "Ask about this repository…" : "Add a repository link to analyse") : "Message Talos..."} ref={promptRef} rows={1} value={why.active ? "" : prompt} /></div>
        <div className="composer-toolbar">
          <div className="composer-tools">
            <WhyMenu action={why} disabled={toolsDisabled} onRepositoryIntel={() => { why.remove(); repositoryIntel.activate(); }}
              onAttach={() => fileRef.current?.click()} attachmentsDisabled={attachmentsDisabled} />
            <ChatModelPicker catalog={models} disabled={toolsDisabled || !models || !!attachment} onChange={onModelChange} value={selectedModel} />
          </div>
          <div className="composer-send-group">
          {contextEstimate && <ContextWindowDetails estimate={contextEstimate} />}
          <button aria-label={speech.listening ? "Stop voice input" : "Start voice input"} aria-pressed={speech.listening} className={`voice-button ${speech.listening ? "is-listening" : ""}`} disabled={!speech.supported || inputDisabled} onClick={speech.toggle} title={speech.supported ? "Browser speech recognition may send audio to your browser provider" : "Voice input is unavailable in this browser"} type="button"><MicrophoneIcon /></button>
          {streaming && <button aria-label="Stop generation" title="Stop generation" className="send-button stop-button" disabled={!runId || cancelling} onClick={onCancel} type="button"><StopIcon /></button>}
          <button aria-label={sendLabel} title={queueFull && !editingQueued ? "Queue is full (3 messages)" : sendLabel} className="send-button"
            disabled={loading || (why.active ? unavailable || !why.target : unavailable || !prompt.trim() || (queueFull && !editingQueued))} type="submit"><SendIcon /></button>
          </div>
        </div>
      </form>
      <p aria-live="polite" className="voice-status">{voiceStatus(speech)}</p>
      <p aria-live="polite" className="upload-status">{uploadStatus}</p>
    </div>
  );
}

type WorkspaceTopbarProps = Readonly<{
  active: Conversation | null;
  agent: AgentSummary | null;
  onNavigationOpen: () => void;
  onSettingsOpen: () => void;
  onThemeToggle: () => void;
  theme: ReturnType<typeof useTheme>["theme"];
}>;

export function WorkspaceTopbar({ active, agent, onNavigationOpen, onSettingsOpen, onThemeToggle, theme }: WorkspaceTopbarProps) {
  return (
    <header className="topbar">
      <button aria-label="Open conversation navigation" title="Open conversation navigation" className="icon-button mobile-menu" onClick={onNavigationOpen} type="button"><MenuIcon /></button>
      <div className="topbar-title">
        <strong>{active ? conversationTitle(active) : "New conversation"}</strong>
        <span><i aria-hidden="true" className="status-dot" />{active?.model_id ? `${active.provider} / ${active.model_id}` : agent ? `${agent.provider} / ${agent.model}` : "Connecting to runtime"}</span>
      </div>
      {active && <span className="snapshot-badge" title="This conversation keeps its original configuration">Config v{active.configuration_version}</span>}
      <ThemeToggle onToggle={onThemeToggle} theme={theme} />
      <button aria-label="Open settings" title="Open settings" className="icon-button mobile-settings" onClick={onSettingsOpen} type="button"><SettingsIcon /></button>
    </header>
  );
}
