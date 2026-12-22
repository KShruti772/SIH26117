"use client";

import React from "react";
import {
  Alert,
  Button,
  Card,
  Col,
  Empty,
  Row,
  Space,
  Statistic,
  Table,
  Tag,
  Typography
} from "antd";
import {
  DatabaseOutlined,
  FileTextOutlined,
  MessageOutlined,
  RobotOutlined,
  SafetyCertificateOutlined,
  ThunderboltOutlined
} from "@ant-design/icons";
import type { AuditLog } from "../../lib/api/audit";
import type { SystemHealthResponse } from "../../lib/api/health";

interface DashboardViewProps {
  username?: string;
  role?: string;
  activeModelName: string;
  documentCount: number;
  documentsLoading: boolean;
  documentsError: string | null;
  conversationCount: number;
  conversationsLoading: boolean;
  conversationsError: string | null;
  modelsLoading: boolean;
  modelsError: string | null;
  health: SystemHealthResponse | null;
  healthLoading: boolean;
  healthError: string | null;
  activityLoading: boolean;
  activityError: string | null;
  recentLogs: AuditLog[];
  onNavigate: (tab: "chat" | "documents" | "rag" | "models" | "sandbox" | "approvals" | "audit" | "access" | "settings" | "about") => void;
  onNewConversation: () => void;
  latestMessage?: { content: string; sourceCount?: number };
}

export default function DashboardView(props: DashboardViewProps) {
  const columns = [
    {
      title: "Time",
      dataIndex: "timestamp",
      width: 105,
      render: (value: string) => (
        <Typography.Text type="secondary" className="font-mono text-xs">
          {new Date(value).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
        </Typography.Text>
      )
    },
    {
      title: "Operator",
      dataIndex: "username",
      render: (value: string | null) => value || "System"
    },
    {
      title: "Action",
      dataIndex: "action",
      render: (value: string) => (
        <Typography.Text className="text-[#83c5f7] font-mono text-xs">
          {value}
        </Typography.Text>
      )
    },
    {
      title: "Component",
      dataIndex: "component",
      responsive: ["md"] as ("md")[]
    },
    {
      title: "Status",
      dataIndex: "status",
      align: "right" as const,
      render: (value: string) => (
        <Tag color={value === "success" ? "success" : "error"} className="text-xs font-medium">
          {value.toUpperCase()}
        </Tag>
      )
    }
  ];

  const docSuffix = props.documentCount === 1 ? "document" : "documents";
  const convSuffix = props.conversationCount === 1 ? "conversation" : "conversations";

  return (
    <div className="aegis-view-stack" style={{ gap: "var(--space-8)" }}>
      {/* View Header */}
      <section className="aegis-view-heading">
        <div>
          <Typography.Title level={2} className="!mb-1">
            Dashboard
          </Typography.Title>
          <Typography.Paragraph className="!mb-0 text-slate-400 text-sm">
            Review documents, conversations and reported runtime status.
          </Typography.Paragraph>
        </div>
        <Space wrap>
          <Tag color={props.health?.services.ai_runtime === "healthy" && !props.healthError && !props.healthLoading ? "success" : "default"}>
            {props.healthLoading ? "CHECKING RUNTIME" : props.healthError || !props.health?.services.ai_runtime ? "RUNTIME UNKNOWN" : props.health.services.ai_runtime === "healthy" ? "RUNTIME ONLINE" : "RUNTIME DEGRADED"}
          </Tag>
          <Tag>{props.role || "Role not reported"}</Tag>
        </Space>
      </section>

      {/* 4 Real Metric Cards */}
      <Row gutter={[24, 24]}>
        <Col xs={24} sm={12} xl={6}>
          <Card className="aegis-stat-card" style={{ height: "100%", borderColor: "var(--card-border)", background: "var(--panel-bg)" }}>
            <Space className="mb-1">
              <RobotOutlined className="text-blue-400" />
              <Typography.Text type="secondary" className="text-sm font-medium">
                ACTIVE MODEL
              </Typography.Text>
            </Space>
            {props.modelsLoading ? <Typography.Text role="status">Loading model…</Typography.Text> : props.modelsError ? <Alert type="error" showIcon title="Model unavailable" description={props.modelsError} /> : <Typography.Title level={4} className="!mb-2 !text-slate-100 font-mono break-words" style={{ overflowWrap: "anywhere" }} title={props.activeModelName}>
              {props.activeModelName || "No active model"}
            </Typography.Title>}
          </Card>
        </Col>

        <Col xs={24} sm={12} xl={6}>
          <Card className="aegis-stat-card" style={{ height: "100%", borderColor: "var(--card-border)", background: "var(--panel-bg)" }}>
            <Space className="mb-1">
              <DatabaseOutlined className="text-indigo-400" />
              <Typography.Text type="secondary" className="text-sm font-medium">
                KNOWLEDGE BASE
              </Typography.Text>
            </Space>
            {props.documentsLoading ? <Typography.Text role="status">Loading documents…</Typography.Text> : props.documentsError ? <Alert type="error" showIcon title="Documents unavailable" description={props.documentsError} /> : <Statistic
              value={props.documentCount}
              loading={props.documentsLoading}
              suffix={<span className="text-xs text-slate-400 font-normal font-sans ml-1">{docSuffix}</span>}
            />}
          </Card>
        </Col>

        <Col xs={24} sm={12} xl={6}>
          <Card className="aegis-stat-card" style={{ height: "100%", borderColor: "var(--card-border)", background: "var(--panel-bg)" }}>
            <Space className="mb-1">
              <MessageOutlined className="text-emerald-400" />
              <Typography.Text type="secondary" className="text-sm font-medium">
                CONVERSATIONS
              </Typography.Text>
            </Space>
            {props.conversationsLoading ? <Typography.Text role="status">Loading conversations…</Typography.Text> : props.conversationsError ? <Alert type="error" showIcon title="Conversations unavailable" description={props.conversationsError} /> : <Statistic
              value={props.conversationCount}
              loading={props.conversationsLoading}
              suffix={<span className="text-xs text-slate-400 font-normal font-sans ml-1">{convSuffix}</span>}
            />}
          </Card>
        </Col>

        <Col xs={24} sm={12} xl={6}>
          <Card className="aegis-stat-card" style={{ height: "100%", borderColor: "var(--card-border)", background: "var(--panel-bg)" }}>
            <Space className="mb-1">
              <SafetyCertificateOutlined className="text-emerald-400" />
              <Typography.Text type="secondary" className="text-sm font-medium">
                AUDIT STATUS
              </Typography.Text>
            </Space>
            {props.healthLoading ? <Typography.Text role="status">Checking audit service…</Typography.Text> : props.healthError ? <Alert type="error" showIcon title="System health unavailable" description={props.healthError} /> : <Tag color={props.health?.services.audit_ledger === "active" ? "success" : "default"}>
              {props.health?.services.audit_ledger === "active" ? "AUDIT ACTIVE" : props.health?.services.audit_ledger === "inactive" ? "AUDIT INACTIVE" : "AUDIT STATUS UNKNOWN"}
            </Tag>}
          </Card>
        </Col>
      </Row>

      {/* Main Panels */}
      <Row gutter={[24, 24]}>
        <Col xs={24} xl={15}>
          <Card
            title={
              <Space>
                <RobotOutlined />
                <span>AI Assistant</span>
              </Space>
            }
            extra={
              <Button type="primary" onClick={() => props.onNavigate("chat")}>
                Open assistant
              </Button>
            }
            className="aegis-panel-card"
          >
            {props.conversationsLoading ? <Typography.Text role="status">Loading conversation activity…</Typography.Text> : props.conversationsError ? <Alert type="error" showIcon title="Conversation activity unavailable" description={props.conversationsError} /> : props.latestMessage ? (
              <div className="aegis-dashboard-preview space-y-3" style={{ padding: "var(--space-6)", background: "var(--element-bg)", border: "1px solid var(--card-border)", borderRadius: "var(--radius-md)", overflowWrap: "anywhere" }}>
                <Typography.Text type="secondary" className="text-sm font-medium block text-slate-400">
                  LATEST CONVERSATION
                </Typography.Text>
                <Typography.Paragraph ellipsis={{ rows: 3, expandable: true }} className="!mb-2 text-slate-200 text-sm">
                  {props.latestMessage.content}
                </Typography.Paragraph>
                {props.latestMessage.sourceCount ? (
                  <Tag color="success">{props.latestMessage.sourceCount} source references attached</Tag>
                ) : (
                  <Tag>General reasoning</Tag>
                )}
              </div>
            ) : (
              <Empty
                description={props.conversationCount ? "Open the assistant to view your conversations." : "Start a conversation to begin."}
                image={Empty.PRESENTED_IMAGE_SIMPLE}
              >
                <Button onClick={props.onNewConversation}>Create conversation</Button>
              </Empty>
            )}
          </Card>
        </Col>

        <Col xs={24} xl={9}>
          <Card
            title={
              <Space>
                <ThunderboltOutlined />
                <span>Quick actions</span>
              </Space>
            }
            className="aegis-panel-card"
          >
            <div className="aegis-action-grid grid grid-cols-2 gap-3">
              <Button
                icon={<SafetyCertificateOutlined />}
                onClick={() => props.onNavigate("approvals")}
                style={{ minHeight: 48, height: "auto", whiteSpace: "normal", textAlign: "left" }} className="flex items-center justify-start text-sm"
              >
                Human Approvals
              </Button>
              <Button
                icon={<FileTextOutlined />}
                onClick={() => props.onNavigate("documents")}
                style={{ minHeight: 48, height: "auto", whiteSpace: "normal", textAlign: "left" }} className="flex items-center justify-start text-sm"
              >
                Upload document
              </Button>
              <Button
                icon={<MessageOutlined />}
                onClick={props.onNewConversation}
                style={{ minHeight: 48, height: "auto", whiteSpace: "normal", textAlign: "left" }} className="flex items-center justify-start text-sm"
              >
                New conversation
              </Button>
              <Button
                icon={<DatabaseOutlined />}
                onClick={() => props.onNavigate("rag")}
                style={{ minHeight: 48, height: "auto", whiteSpace: "normal", textAlign: "left" }} className="flex items-center justify-start text-sm"
              >
                Query knowledge
              </Button>
              <Button
                icon={<RobotOutlined />}
                onClick={() => props.onNavigate("models")}
                style={{ minHeight: 48, height: "auto", whiteSpace: "normal", textAlign: "left" }} className="flex items-center justify-start text-sm col-span-2 sm:col-span-1"
              >
                Manage models
              </Button>
            </div>
          </Card>
        </Col>

        <Col span={24}>
          <Card
            title="Recent system activity"
            extra={
              props.role === "admin" ? (
                <Button type="link" onClick={() => props.onNavigate("audit")}>
                  View audit ledger
                </Button>
              ) : null
            }
            className="aegis-panel-card"
          >
            {props.role !== "admin" ? <Alert type="info" showIcon title="System activity requires administrator access." /> : props.activityError ? <Alert type="error" showIcon title="System activity unavailable" description={props.activityError} /> : <Table
              rowKey="id"
              size="middle"
              pagination={false}
              scroll={{ x: 650 }}
              columns={columns}
              dataSource={props.recentLogs}
              loading={props.activityLoading}
              locale={{
                emptyText: (
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description={props.activityLoading ? "Loading system activity…" : "No recorded activity yet."}
                  />
                )
              }}
            />}
          </Card>
        </Col>
      </Row>
    </div>
  );
}
