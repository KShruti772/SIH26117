"use client";

import React, { useState } from "react";
import {
  Alert,
  Badge,
  Button,
  Card,
  Empty,
  Input,
  Radio,
  Space,
  Tag,
  Typography
} from "antd";
import {
  ClockCircleOutlined,
  CodeOutlined,
  DatabaseOutlined,
  DeleteOutlined,
  HistoryOutlined,
  ReloadOutlined,
  RobotOutlined,
  SearchOutlined
} from "@ant-design/icons";
import type { ConversationSession } from "../../lib/api/chat";
import type { SandboxHistoryItem } from "./SandboxView";
import type { RagQueryResponse, GroundedAnswerResponse } from "../../lib/api/rag";

export interface KnowledgeHistoryItem {
  id: string;
  query: string;
  timestamp: string;
  response: GroundedAnswerResponse | RagQueryResponse | null;
}

export type HistoryFilterCategory = "ALL" | "AI" | "KNOWLEDGE" | "CODE";

interface HistoryViewProps {
  conversations: ConversationSession[];
  conversationsLoading: boolean;
  conversationsError: string | null;
  onRefreshConversations: () => void;
  onSelectConversation: (sessionId: string) => void;
  onDeleteConversation: (sessionId: string, e: React.MouseEvent) => void;
  
  sandboxHistory: SandboxHistoryItem[];
  onSelectSandbox: (item: SandboxHistoryItem) => void;
  onClearSandboxHistory: () => void;

  knowledgeHistory: KnowledgeHistoryItem[];
  onSelectKnowledge: (item: KnowledgeHistoryItem) => void;
  onClearKnowledgeHistory: () => void;

  onNavigateTab: (tab: "chat" | "rag" | "sandbox") => void;
}

interface UnifiedHistoryItem {
  id: string;
  category: "AI" | "KNOWLEDGE" | "CODE";
  title: string;
  timestamp: string;
  badgeText?: string;
  badgeColor?: string;
  rawItem: any;
}

function groupItemsByDate(items: UnifiedHistoryItem[]): {
  today: UnifiedHistoryItem[];
  yesterday: UnifiedHistoryItem[];
  earlier: UnifiedHistoryItem[];
} {
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const yesterdayStart = todayStart - 86400000;

  const today: UnifiedHistoryItem[] = [];
  const yesterday: UnifiedHistoryItem[] = [];
  const earlier: UnifiedHistoryItem[] = [];

  items.forEach((item) => {
    const itemTime = new Date(item.timestamp).getTime();
    if (isNaN(itemTime)) { earlier.push(item); return; }
    if (itemTime >= todayStart) {
      today.push(item);
    } else if (itemTime >= yesterdayStart) {
      yesterday.push(item);
    } else {
      earlier.push(item);
    }
  });

  return { today, yesterday, earlier };
}

export default function HistoryView(props: HistoryViewProps) {
  const [filter, setFilter] = useState<HistoryFilterCategory>("ALL");
  const [searchQuery, setSearchQuery] = useState("");

  // Build unified items list
  const unifiedItems: UnifiedHistoryItem[] = [];

  // 1. AI Conversations
  props.conversations.forEach((c) => {
    unifiedItems.push({
      id: `conv_${c.id}`,
      category: "AI",
      title: c.title || "Untitled conversation",
      timestamp: c.updated_at || c.created_at || "",
      badgeText: "AI ASSISTANT",
      badgeColor: "blue",
      rawItem: c
    });
  });

  // 2. Knowledge Searches
  props.knowledgeHistory.forEach((k) => {
    unifiedItems.push({
      id: `rag_${k.id}`,
      category: "KNOWLEDGE",
      title: k.query,
      timestamp: k.timestamp,
      badgeText: "KNOWLEDGE",
      badgeColor: "cyan",
      rawItem: k
    });
  });

  // 3. Code Executions
  props.sandboxHistory.forEach((s) => {
    unifiedItems.push({
      id: `code_${s.id}`,
      category: "CODE",
      title: s.code.split("\n")[0].substring(0, 60) || "Python Execution",
      timestamp: s.timestamp,
      badgeText: "SANDBOX",
      badgeColor: "purple",
      rawItem: s
    });
  });

  // Sort descending by timestamp
  unifiedItems.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());

  // Filter by category and search
  const filteredItems = unifiedItems.filter((item) => {
    const matchesCategory = filter === "ALL" || item.category === filter;
    const matchesSearch = !searchQuery.trim() || item.title.toLowerCase().includes(searchQuery.toLowerCase());
    return matchesCategory && matchesSearch;
  });

  const { today, yesterday, earlier } = groupItemsByDate(filteredItems);

  const handleClickItem = (item: UnifiedHistoryItem) => {
    if (item.category === "AI") {
      props.onSelectConversation(item.rawItem.id);
      props.onNavigateTab("chat");
    } else if (item.category === "KNOWLEDGE") {
      props.onSelectKnowledge(item.rawItem);
      props.onNavigateTab("rag");
    } else if (item.category === "CODE") {
      props.onSelectSandbox(item.rawItem);
      props.onNavigateTab("sandbox");
    }
  };

  const renderSection = (title: string, list: UnifiedHistoryItem[]) => {
    if (list.length === 0) return null;

    return (
      <div className="space-y-3 mb-6">
        <div className="flex items-center space-x-2 px-1">
          <ClockCircleOutlined className="text-slate-400 text-xs" />
          <Typography.Text strong className="text-sm text-slate-300">
            {title} ({list.length})
          </Typography.Text>
        </div>
        <div className="grid grid-cols-1 gap-2">
          {list.map((item) => (
            <div
              key={item.id}
              role="button"
              tabIndex={0}
              aria-label={`Open ${item.badgeText || item.category}: ${item.title}`}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  handleClickItem(item);
                }
              }}
              onClick={() => handleClickItem(item)}
              className="p-5 bg-[var(--panel-bg)] hover:bg-[var(--surface-hover)] border border-[var(--card-border)] hover:border-blue-500/50 rounded-xl cursor-pointer transition-colors group"
            >
              <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
                <Tag color={item.badgeColor} className="!mr-0 font-bold text-xs">
                  {item.badgeText}
                </Tag>
                <Typography.Text type="secondary" className="text-xs font-mono">
                  {new Date(item.timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                </Typography.Text>
              </div>
              <Typography.Paragraph
                ellipsis={{ rows: 2 }}
                className="!mb-1 font-semibold text-slate-100 group-hover:text-blue-400 transition-colors text-sm"
              >
                {item.title}
              </Typography.Paragraph>
            </div>
          ))}
        </div>
      </div>
    );
  };

  return (
    <div className="aegis-view-stack" style={{ gap: "var(--space-8)" }}>
      {/* Heading */}
      <section className="aegis-view-heading">
        <div>
          <Typography.Title level={2} className="!mb-1">
            Workspace History
          </Typography.Title>
          <Typography.Paragraph className="!mb-0 text-slate-400 text-sm">
            A unified timeline of your authorized workspace activity.
          </Typography.Paragraph>
        </div>
        <Space wrap>
          <Button icon={<ReloadOutlined />} onClick={props.onRefreshConversations} loading={props.conversationsLoading}>
            Refresh
          </Button>
        </Space>
      </section>

      {/* Filter and Search Controls */}
      <Card className="aegis-panel-card">
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <Radio.Group
            style={{ display: "flex", flexWrap: "wrap", gap: 4 }}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            buttonStyle="solid"
            size="middle"
          >
            <Radio.Button value="ALL">
              <Space size="small">
                <span>ALL</span>
                <Badge count={unifiedItems.length} style={{ backgroundColor: "#334155" }} />
              </Space>
            </Radio.Button>
            <Radio.Button value="AI">
              <Space size="small">
                <RobotOutlined />
                <span>AI ASSISTANT</span>
                <Badge count={props.conversations.length} style={{ backgroundColor: "#1e3a8a" }} />
              </Space>
            </Radio.Button>
            <Radio.Button value="KNOWLEDGE">
              <Space size="small">
                <DatabaseOutlined />
                <span>KNOWLEDGE BASE</span>
                <Badge count={props.knowledgeHistory.length} style={{ backgroundColor: "#0e7490" }} />
              </Space>
            </Radio.Button>
            <Radio.Button value="CODE">
              <Space size="small">
                <CodeOutlined />
                <span>SANDBOX</span>
                <Badge count={props.sandboxHistory.length} style={{ backgroundColor: "#581c87" }} />
              </Space>
            </Radio.Button>
          </Radio.Group>

          <Input
            aria-label="Search workspace history"
            placeholder="Search history..."
            prefix={<SearchOutlined />}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            style={{ maxWidth: 300 }}
            allowClear
          />
        </div>
      </Card>

      {(filter === "ALL" || filter === "AI") && props.conversationsLoading && <div role="status" aria-live="polite">Loading conversation history…</div>}
      {(filter === "ALL" || filter === "AI") && props.conversationsError && <Alert role="alert" type="error" title="Conversation history unavailable" description={props.conversationsError} action={<Button onClick={props.onRefreshConversations}>Retry</Button>} />}
      {/* History Listing */}
      {filteredItems.length === 0 ? (
        <Card className="aegis-panel-card p-8 text-center">
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={
              searchQuery
                ? `No history items matching "${searchQuery}".`
                : (filter === "ALL" || filter === "AI") && props.conversationsLoading ? "Conversation history is loading." : (filter === "ALL" || filter === "AI") && props.conversationsError ? "Conversation history could not be loaded." : "No activity yet."
            }
          />
        </Card>
      ) : (
        <div>
          {renderSection("Today", today)}
          {renderSection("Yesterday", yesterday)}
          {renderSection("Earlier", earlier)}
        </div>
      )}
    </div>
  );
}
