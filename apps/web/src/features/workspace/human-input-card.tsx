"use client";

import { useEffect, useId, useRef, useState } from "react";
import { SendIcon } from "@/components/icons";
import type { HumanAnswer, HumanInput } from "@/lib/contracts";

export function HumanInputCard({ pending, busy, error, onAnswer }: Readonly<{
  pending: HumanInput;
  busy: boolean;
  error: string | null;
  onAnswer: (answer: HumanAnswer) => void;
}>) {
  const fieldId = useId();
  const first = useRef<HTMLInputElement>(null);
  const [option, setOption] = useState<number | null>(null);
  const [custom, setCustom] = useState("");
  const answer = option !== null ? { option } : custom.trim() ? { custom: custom.trim() } : null;

  useEffect(() => { first.current?.focus(); }, []);

  return <div className="composer-wrap">
    <form className="human-input-card" onSubmit={(event) => {
      event.preventDefault();
      if (answer && !busy) onAnswer(answer);
    }}>
      <fieldset disabled={busy}>
        <legend>{pending.question}</legend>
        {pending.details && <pre className="human-input-details">{JSON.stringify(pending.details, null, 2)}</pre>}
        <ol className="human-input-options">
          {pending.options.map((label, index) => <li key={label}>
            <label className="human-input-option">
              <input type="radio" name={fieldId} ref={index === 0 ? first : undefined}
                checked={option === index} onChange={() => { setCustom(""); setOption(index); }}
                onKeyDown={(event) => { if (event.key === "Enter") event.preventDefault(); }} />
              <span className="human-input-row">
                <span aria-hidden="true">{index + 1}.</span><span>{label}</span>
                <span className="human-input-check" aria-hidden="true">✓</span>
              </span>
            </label>
          </li>)}
        </ol>
        <label className="sr-only" htmlFor={fieldId}>Custom value</label>
        <input className="human-input-custom" id={fieldId} placeholder="or enter a custom value"
          value={custom} maxLength={2000} onChange={(event) => { setOption(null); setCustom(event.target.value); }}
          aria-describedby={pending.kind === "approval" ? `${fieldId}-hint` : undefined} />
        {pending.kind === "approval" && <p className="human-input-hint" id={`${fieldId}-hint`}>
          Custom feedback skips this proposal so Talos can revise it.
        </p>}
      </fieldset>
      {error && <p className="human-input-error" role="alert">{error}</p>}
      <div className="human-input-footer">
        <span aria-label={`Question ${pending.index} of ${pending.total}`}>{pending.index}/{pending.total}</span>
        <button className="send-button" type="submit" title="Send answer" aria-label="Send answer" disabled={!answer || busy}><SendIcon /></button>
      </div>
    </form>
  </div>;
}
