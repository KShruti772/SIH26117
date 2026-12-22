"use client";

import React from "react";
import { Avatar, Badge, Button, Divider, Menu, Tag, Typography } from "antd";
import type { MenuProps } from "antd";
import {
  AppstoreOutlined,
  AuditOutlined,
  CloudServerOutlined,
  CodeOutlined,
  DatabaseOutlined,
  FileTextOutlined,
  HistoryOutlined,
  InfoCircleOutlined,
  LogoutOutlined,
  RobotOutlined,
  SafetyCertificateOutlined,
  SettingOutlined,
  TeamOutlined
} from "@ant-design/icons";
import { useAuth } from "../providers/AuthProvider";
import type { ApiReadiness } from "../../lib/api/health";

export type TabId =
  | "dashboard"
  | "chat"
  | "rag"
  | "documents"
  | "models"
  | "sandbox"
  | "history"
  | "approvals"
  | "audit"
  | "access"
  | "settings"
  | "about";

interface SidebarProps {
  activeTab: TabId;
  setActiveTab: (tab: TabId) => void;
  isMobileDrawer?: boolean;
  apiStatus: ApiReadiness;
  onNavigate: (tab: TabId, keyboard: boolean) => void;
}

export default function Sidebar({ activeTab, isMobileDrawer = false, apiStatus, onNavigate }: SidebarProps) {
  const { user, logout, signingOut } = useAuth();
  const isAdmin = user?.role === "admin";

  const items: MenuProps["items"] = [
    {
      type: "group",
      label: "WORKSPACE",
      children: [
        { key: "dashboard", icon: <AppstoreOutlined />, label: "Dashboard" },
        { key: "chat", icon: <RobotOutlined />, label: "AI Assistant" },
        { key: "approvals", icon: <SafetyCertificateOutlined />, label: "Human Approvals" },
        { key: "history", icon: <HistoryOutlined />, label: "Workspace History" }
      ]
    },
    {
      type: "group",
      label: "KNOWLEDGE",
      children: [
        { key: "documents", icon: <FileTextOutlined />, label: "Documents" },
        { key: "rag", icon: <DatabaseOutlined />, label: "Knowledge Base" }
      ]
    },
    {
      type: "group",
      label: "AI RUNTIME",
      children: [
        { key: "models", icon: <CloudServerOutlined />, label: "Models" },
        { key: "sandbox", icon: <CodeOutlined />, label: "Sandbox" }
      ]
    },
    ...(isAdmin
      ? [
          {
            type: "group" as const,
            label: "SECURITY",
            children: [
              { key: "access", icon: <TeamOutlined />, label: "User Management" },
              { key: "audit", icon: <AuditOutlined />, label: "Audit Ledger" }
            ]
          }
        ]
      : []),
    {
      type: "group",
      label: "SYSTEM",
      children: [
        { key: "settings", icon: <SettingOutlined />, label: "Settings" },
        { key: "about", icon: <InfoCircleOutlined />, label: "About AEGIS" }
      ]
    }
  ];

  return (
    <div
      id={isMobileDrawer ? "aegis-mobile-navigation" : "aegis-desktop-navigation"}
      role="navigation"
      aria-label="Main Navigation"
      className={`aegis-sider-content ${isMobileDrawer ? "aegis-sider-mobile" : ""}`}
    >
      <div className="aegis-brand">
        <div className="aegis-brand-mark">
          <SafetyCertificateOutlined />
        </div>
        <div>
          <Typography.Text strong className="aegis-brand-title">
            AEGIS
          </Typography.Text>
          <div className="aegis-brand-subtitle">Sovereign AI Workbench</div>
        </div>
      </div>
      <div className="aegis-node-status" title={apiStatus.detail}>
        <Badge status={apiStatus.state === "healthy" ? "success" : apiStatus.state === "checking" ? "processing" : "error"} /> {apiStatus.label}
      </div>
      <Menu
        className="aegis-nav-menu"
        theme="dark"
        mode="inline"
        selectedKeys={[activeTab]}
        items={items}
        onClick={({ key, domEvent }) => onNavigate(key as TabId, domEvent.type.startsWith("key") || ("detail" in domEvent && domEvent.detail === 0))}
      />
      <div className="aegis-sider-footer">
        <Divider />
        <div className="aegis-user-row">
          <Avatar size={34} className="aegis-avatar">
            {(user?.username || "AG").slice(0, 2).toUpperCase()}
          </Avatar>
          <div className="aegis-user-meta">
            <Typography.Text strong ellipsis>
              {user?.username || "Operator"}
            </Typography.Text>
            <Tag color={isAdmin ? "gold" : "blue"}>{user?.role || "Role not reported"}</Tag>
            {signingOut && <Typography.Text role="status">Signing out…</Typography.Text>}
          </div>
          <Button
            type="text"
            icon={<LogoutOutlined />}
            aria-label={signingOut ? "Signing out" : "Sign out"}
            loading={signingOut}
            disabled={signingOut}
            title="Sign out"
            onClick={logout}
          />
        </div>
      </div>
    </div>
  );
}
