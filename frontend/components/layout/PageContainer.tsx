"use client";

import React, { useEffect, useRef } from "react";
import type { RefObject } from "react";
import type { TabId } from "./Sidebar";

export function focusWorkbenchHeading() {
  document.getElementById("aegis-workbench-heading")?.focus();
}

interface Props {
  children: React.ReactNode;
  activeTab: TabId;
  pageTitle: string;
  focusRequestRef: RefObject<boolean>;
  deferFocus: boolean;
}

export default function PageContainer({ children, activeTab, pageTitle, focusRequestRef, deferFocus }: Props) {
  const content = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // Reuse the screen's existing visible heading. An ARIA level normalises
    // legacy h2 page titles without adding a second visible title or changing
    // feature-screen markup and styles.
    const heading = content.current?.querySelector<HTMLElement>("h1, h2");
    if (!heading) return;
    const attributes = ["id", "role", "aria-level", "tabindex"];
    const previous = attributes.map((attribute) => heading.getAttribute(attribute));
    heading.id = "aegis-workbench-heading";
    heading.setAttribute("role", "heading");
    heading.setAttribute("aria-level", "1");
    heading.tabIndex = -1;
    if (focusRequestRef.current && !deferFocus) {
      heading.focus();
      focusRequestRef.current = false;
    }
    return () => {
      attributes.forEach((attribute, index) => {
        const value = previous[index];
        if (value === null) heading.removeAttribute(attribute);
        else heading.setAttribute(attribute, value);
      });
    };
  }, [activeTab, focusRequestRef, deferFocus]);

  return (
    <main id="aegis-workbench-content" tabIndex={-1} aria-label={pageTitle} className="aegis-page-container">
      <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">{pageTitle} view</span>
      <div ref={content} className="aegis-page-content">{children}</div>
    </main>
  );
}
