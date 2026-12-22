"use client";

import React from "react";
import { Button, Input, Popconfirm, Skeleton, Tooltip } from "antd";
import {
  ClockCircleOutlined,
  DeleteOutlined,
  MessageOutlined,
  PlusOutlined,
  ReloadOutlined,
  SearchOutlined
} from "@ant-design/icons";
import type { ConversationSession } from "../../lib/api/chat";

interface ChatSidebarProps {
  conversations: ConversationSession[];
  activeSessionId: string | null;
  loading: boolean;
  error: string | null;
  onSelectConversation: (sessionId: string) => void;
  onNewConversation: () => void;
  onDeleteConversation: (sessionId: string, e?: React.MouseEvent) => void;
  onRetry: () => void;
  searchQuery: string;
  setSearchQuery: (query: string) => void;
  title?: string | null;
}

function groupConversationsByDate(conversations: ConversationSession[]): {
  today: ConversationSession[];
  yesterday: ConversationSession[];
  older: ConversationSession[];
} {
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const yesterdayStart = todayStart - 86400000;

  const today: ConversationSession[] = [];
  const yesterday: ConversationSession[] = [];
  const older: ConversationSession[] = [];

  conversations.forEach((conv) => {
    const timeStr = conv.last_message_at || conv.updated_at || conv.created_at;
    const convTime = new Date(timeStr).getTime();
    if (isNaN(convTime) || convTime >= todayStart) {
      today.push(conv);
    } else if (convTime >= yesterdayStart) {
      yesterday.push(conv);
    } else {
      older.push(conv);
    }
  });

  return { today, yesterday, older };
}

export default function ChatSidebar({
  conversations,
  activeSessionId,
  loading,
  error,
  onSelectConversation,
  onNewConversation,
  onDeleteConversation,
  onRetry,
  searchQuery,
  setSearchQuery,
  title = "CONVERSATIONS"
}: ChatSidebarProps) {
  const filtered = conversations.filter(
    (c) =>
      !searchQuery.trim() ||
      (c.title && c.title.toLowerCase().includes(searchQuery.toLowerCase()))
  );

  const { today, yesterday, older } = groupConversationsByDate(filtered);

  const renderGroup = (groupTitle: string, items: ConversationSession[]) => {
    if (items.length === 0) return null;

    return (
      <div className="space-y-1.5 mb-5">
        <div className="flex items-center space-x-1.5 px-3 py-1 text-xs font-medium text-slate-400">
          <ClockCircleOutlined className="text-xs" />
          <span>{groupTitle}</span>
          <span className="text-slate-600 font-mono text-xs">({items.length})</span>
        </div>

        {items.map((conv) => {
          const isActive = activeSessionId === conv.id;
          const timestamp = conv.last_message_at || conv.updated_at || conv.created_at;
          const date = new Date(timestamp);
          const validDate = !Number.isNaN(date.getTime());
          const displayTime = validDate ? date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "Time unavailable";

          return (
            <div
              key={conv.id}
              className={`w-full p-3 rounded-lg border transition-colors cursor-pointer flex items-center justify-between group relative text-left ${
                isActive
                  ? "bg-blue-600/15 border-blue-500/40 text-slate-100 font-semibold"
                  : "bg-[#090e1a]/60 hover:bg-[#0f172a] border-slate-800/80 text-slate-300 hover:border-slate-700 font-medium"
              }`}
            >
              {isActive && (
                <span className="absolute left-0 top-1/2 -translate-y-1/2 h-7 w-1 rounded-r-full bg-blue-500" />
              )}

              <button type="button" onClick={() => onSelectConversation(conv.id)}
                aria-label={`Open conversation: ${conv.title || "New Conversation"}`}
                aria-current={isActive ? "true" : undefined}
                className="flex-1 min-w-0 pr-2 space-y-1 text-left cursor-pointer">
                <span className="text-sm font-semibold block break-all" title={conv.title}>
                  {conv.title || "New Conversation"}
                </span>
                <span className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                  <time dateTime={validDate ? date.toISOString() : undefined} title={validDate ? date.toLocaleString() : undefined}>{displayTime}</time>
                  {isActive && <span className="text-blue-300">Selected</span>}
                </span>
              </button>

              <Popconfirm
                title="Delete this conversation?"
                description="This cannot be undone."
                okText="Delete"
                okButtonProps={{ danger: true }}
                onConfirm={() => onDeleteConversation(conv.id)}
              >
                <Tooltip title="Delete conversation">
                  <button
                    type="button"
                    className="opacity-100 p-1.5 text-slate-400 hover:text-rose-400 transition-opacity cursor-pointer rounded-lg hover:bg-rose-500/10"
                    aria-label={`Delete ${conv.title || "conversation"}`}
                  >
                    <DeleteOutlined className="text-xs" />
                  </button>
                </Tooltip>
              </Popconfirm>
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <div className="h-full min-h-0 flex flex-col bg-[var(--panel-bg)] overflow-hidden">
      {/* Panel Header */}
      <div className="p-4 border-b border-slate-800/80 space-y-3 bg-[var(--element-bg)] shrink-0">
        <div className="flex items-center justify-between">
          {title && <div className="flex items-center space-x-2"><MessageOutlined className="text-blue-400 text-sm" /><h2 className="text-base font-semibold text-slate-200">{title}</h2></div>}
          <span className="text-xs text-slate-400 font-mono">
            {conversations.length} {conversations.length === 1 ? "session" : "sessions"}
          </span>
        </div>

        <Button
          onClick={onNewConversation}
          type="primary"
          icon={<PlusOutlined />}
          className="w-full h-9 flex items-center justify-center text-xs font-semibold shadow-md"
        >
          New conversation
        </Button>

        {/* Search filter */}
        <Input
          prefix={<SearchOutlined className="text-slate-500 text-xs" />}
          aria-label="Filter conversations"
          placeholder="Filter conversations…"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          allowClear
          className="text-sm"
        />
      </div>

      {/* Conversation List Stream */}
      <div className="flex-1 overflow-y-auto p-3 space-y-1">
        {loading && conversations.length === 0 ? (
          <div className="p-4 space-y-3">
            <Skeleton active paragraph={{ rows: 3 }} />
          </div>
        ) : error ? (
          <div className="p-4 text-center space-y-3">
            <p className="text-xs text-rose-400">{error}</p>
            <Button size="small" icon={<ReloadOutlined />} onClick={onRetry}>
              Retry
            </Button>
          </div>
        ) : filtered.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500 space-y-1">
            <p className="font-semibold text-slate-400">
              {searchQuery ? "No conversations match your filter." : "No conversations yet"}
            </p>
            {!searchQuery && (
              <p className="text-xs text-slate-500">Start a new conversation to begin.</p>
            )}
          </div>
        ) : (
          <div>
            {renderGroup("Today", today)}
            {renderGroup("Yesterday", yesterday)}
            {renderGroup("Older", older)}
          </div>
        )}
      </div>
    </div>
  );
}
