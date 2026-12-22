import React from "react";
import { Alert, Card as AntCard, Empty, Spin } from "antd";
interface CardProps { title?: string; description?: string; icon?: React.ReactNode; status?: React.ReactNode; footer?: React.ReactNode; loading?: boolean; empty?: boolean; emptyMessage?: string; error?: string | null; children?: React.ReactNode; className?: string; }
export default function Card({ title, description, icon, status, footer, loading, empty, emptyMessage = "No records found.", error, children, className }: CardProps) {
  const heading = title ? <div><h2 className="aegis-card-title inline-flex items-center gap-2">{icon}{title}</h2>{description && <div className="aegis-card-description">{description}</div>}</div> : undefined;
  return <AntCard className={`aegis-panel-card aegis-card-component ${className || ""}`} title={heading} extra={status} aria-busy={Boolean(loading)} actions={footer ? [footer] : undefined}>{loading ? <div className="aegis-async-state" role="status" aria-live="polite"><Spin aria-hidden="true" /><span className="aegis-secondary-copy">Loading data…</span></div> : error ? <Alert type="error" showIcon title="Unable to load this section" description={error} /> : empty ? <div className="aegis-async-state"><Empty description={emptyMessage} /></div> : children}</AntCard>;
}
