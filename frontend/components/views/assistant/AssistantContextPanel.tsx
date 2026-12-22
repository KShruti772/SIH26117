"use client";

import React from "react";
import { Cpu, Database } from "lucide-react";
import type { DocumentInfo } from "../../../lib/api/rag";
import type { ModelProfile } from "../../../lib/api/models";
import Button from "../../ui/Button";

interface AssistantContextPanelProps {
  documents: DocumentInfo[];
  currentModel: ModelProfile | null;
  isAdmin: boolean;
  onOpenDocuments: () => void;
  onOpenModels: () => void;
}

export default function AssistantContextPanel({
  documents,
  currentModel,
  isAdmin,
  onOpenDocuments,
  onOpenModels,
}: AssistantContextPanelProps) {
  const modelName = currentModel?.display_name || currentModel?.model_id;

  return (
    <aside className="aegis-assistant-context" aria-label="Workspace resources">
      <section className="aegis-assistant-context-section" style={{ padding: "var(--space-5)", background: "var(--panel-bg)", borderColor: "var(--card-border)", borderRadius: "var(--radius-lg)" }}>
        <div className="aegis-assistant-context-heading">
          <Database className="h-4 w-4 text-indigo-400" />
          <h2 style={{ fontSize: "var(--font-size-secondary)" }}>Workspace documents</h2>
        </div>

        <div className="space-y-2">
          <p className="aegis-secondary-copy">{documents.length ? `${documents.length} authorized document${documents.length === 1 ? "" : "s"} available.` : "No authorized documents available."}</p>
          <p className="aegis-secondary-copy">Availability does not establish support for an answer. Inspect sources attached to the response.</p>
          <Button variant="ghost" onClick={onOpenDocuments} className="px-0">Open documents</Button>
        </div>
      </section>

      <section className="aegis-assistant-context-section" style={{ padding: "var(--space-5)", background: "var(--panel-bg)", borderColor: "var(--card-border)", borderRadius: "var(--radius-lg)" }}>
        <div className="aegis-assistant-context-heading">
          <Cpu className="h-4 w-4 text-blue-400" />
          <h2 style={{ fontSize: "var(--font-size-secondary)" }}>Model</h2>
        </div>
        {modelName ? (
          <div className="space-y-2">
            <p className="aegis-assistant-model-name" title={modelName}>{modelName}</p>
            <p className="aegis-secondary-copy">Active model reported by backend</p>
          </div>
        ) : (
          <p className="aegis-secondary-copy">No active model reported by runtime.</p>
        )}
        {isAdmin && <Button variant="ghost" onClick={onOpenModels} className="px-0 mt-2">Manage models</Button>}
      </section>
    </aside>
  );
}
