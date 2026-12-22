"use client";

import React from "react";
import { Avatar, Badge, Breadcrumb, Button, Space, Tag, Typography } from "antd";
import { LogoutOutlined, MenuOutlined, SafetyCertificateOutlined } from "@ant-design/icons";
import { useAuth } from "../providers/AuthProvider";
import type { ApiReadiness } from "../../lib/api/health";
import { TabId } from "./Sidebar";

export const TAB_LABELS: Record<TabId, [string, string]> = {
  dashboard: ["Workspace", "Dashboard"],
  chat: ["Workspace", "AI Assistant"],
  history: ["Workspace", "Workspace History"],
  approvals: ["Workspace", "Human Approvals"],
  rag: ["Knowledge", "Knowledge Base"],
  documents: ["Knowledge", "Documents"],
  models: ["AI Runtime", "Models"],
  sandbox: ["AI Runtime", "Sandbox"],
  audit: ["Security", "Audit Ledger"],
  access: ["Security", "User Management"],
  settings: ["System", "Settings"],
  about: ["System", "About AEGIS"]
};

interface HeaderProps {
  activeTab: TabId;
  currentModelName?: string;
  documentCount?: number;
  menuOpen?: boolean;
  onMenuToggle?: () => void;
  navigationId: string;
  apiStatus: ApiReadiness;
}

export default function Header({ activeTab, menuOpen = false, onMenuToggle, navigationId, apiStatus }: HeaderProps) {
  const { user, logout, signingOut } = useAuth();
  const [category, label] = TAB_LABELS[activeTab];

  return (
    <header className="aegis-header">
      <Space size={12} className="aegis-header-location">
        <Button
          className="aegis-navigation-toggle"
          type="text"
          icon={<MenuOutlined />}
          aria-label={menuOpen ? "Close navigation menu" : "Open navigation menu"}
          aria-expanded={menuOpen}
          aria-controls={menuOpen ? navigationId : undefined}
          title={menuOpen ? "Close navigation menu" : "Open navigation menu"}
          onClick={onMenuToggle}
        />
        <SafetyCertificateOutlined className="aegis-header-shield" />
        <Typography.Text strong className="aegis-header-brand">AEGIS</Typography.Text>
        <Breadcrumb aria-label="Workbench location" items={[{ title: category }, { title: label }]} />
      </Space>
      <Space size={14} className="aegis-header-account">
        <Tag className="aegis-header-status" title={apiStatus.detail} role="status" aria-live="polite" aria-atomic="true">
          <Badge status={apiStatus.state === "healthy" ? "success" : apiStatus.state === "checking" ? "processing" : "error"} />{" "}
          {apiStatus.label}
        </Tag>
        <Space size={8} className="aegis-header-user">
          <span role="img" aria-label={user?.username ? `Account: ${user.username}` : "Account"}>
            <Avatar size={30} className="aegis-avatar">
              {(user?.username || "AG").slice(0, 2).toUpperCase()}
            </Avatar>
          </span>
          <Typography.Text strong className="aegis-header-username" title={user?.username}>{user?.username}</Typography.Text>
          <Typography.Text className="aegis-header-role">{user?.role || "Role not reported"}</Typography.Text>
          <Button
            type="text"
            icon={<LogoutOutlined />}
            aria-label={signingOut ? "Signing out" : "Sign out"}
            loading={signingOut}
            disabled={signingOut}
            title="Sign out"
            onClick={logout}
          >{signingOut ? "Signing out…" : null}</Button>
        </Space>
      </Space>
    </header>
  );
}
