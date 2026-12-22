"use client";

import React, { useState, useEffect, useRef } from "react";
import { Drawer, Layout } from "antd";
import Sidebar, { TabId } from "./Sidebar";
import Header, { TAB_LABELS } from "./Header";
import PageContainer, { focusWorkbenchHeading } from "./PageContainer";
import { healthApi } from "../../lib/api/health";
import type { ApiReadiness } from "../../lib/api/health";

const { Content, Sider } = Layout;

interface AppShellProps {
  children: React.ReactNode;
  activeTab: TabId;
  setActiveTab: (tab: TabId) => void;
  currentModelName?: string;
  documentCount?: number;
}

export default function AppShell(props: AppShellProps) {
  // Navigation menu state: persists across client-side workspace changes on desktop
  const [desktopNavOpen, setDesktopNavOpen] = useState<boolean>(true);
  const [mobileNavOpen, setMobileNavOpen] = useState<boolean>(false);
  const [isMobile, setIsMobile] = useState<boolean>(false);

  const focusRequestRef = useRef(false);
  const [apiStatus, setApiStatus] = useState<ApiReadiness>({ state: "checking", label: "Checking API", detail: "Waiting for the basic health endpoint." });

  useEffect(() => {
    let cancelled = false;
    healthApi.getReadiness().then((status) => {
      if (!cancelled) setApiStatus(status);
    }).catch((error: unknown) => {
      if (!cancelled) setApiStatus({ state: "unavailable", label: "API unavailable", detail: error instanceof Error ? error.message : "Unable to check the backend API." });
    });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    const handleResize = () => {
      const mobile = window.innerWidth < 768;
      setIsMobile(mobile);
      if (!mobile) setMobileNavOpen(false);
    };

    handleResize();
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);

  const handleMenuToggle = () => {
    if (isMobile) {
      setMobileNavOpen((prev) => !prev);
    } else {
      setDesktopNavOpen((prev) => !prev);
    }
  };

  const handleNavigate = (tab: TabId, keyboard: boolean) => {
    focusRequestRef.current = keyboard && tab !== props.activeTab;
    props.setActiveTab(tab);
    if (isMobile) setMobileNavOpen(false);
  };

  const isMenuOpen = isMobile ? mobileNavOpen : desktopNavOpen;

  return (
    <Layout className="aegis-app-shell">
      <a className="aegis-workbench-skip" href="#aegis-workbench-content">Skip to workbench content</a>
      {/* Desktop Persistent Collapsible Sidebar */}
      {!isMobile && (
        <Sider
          width="var(--sidebar-width)"
          collapsedWidth={0}
          collapsed={!desktopNavOpen}
          trigger={null}
          className="aegis-desktop-sider"
          style={{
            background: "var(--element-bg)",
            borderRight: desktopNavOpen ? "1px solid var(--card-border)" : "none",
            transition: "all 0.2s cubic-bezier(0.4, 0, 0.2, 1)"
          }}
        >
          {desktopNavOpen && <Sidebar
            activeTab={props.activeTab}
            setActiveTab={props.setActiveTab}
            isMobileDrawer={false}
            apiStatus={apiStatus}
            onNavigate={handleNavigate}
          />}
        </Sider>
      )}

      {/* Mobile Responsive Navigation Drawer */}
      <Drawer
        placement="left"
        open={isMobile && mobileNavOpen}
        onClose={() => setMobileNavOpen(false)}
        afterOpenChange={(open) => {
          if (!open && focusRequestRef.current) {
            // The drawer restores its trigger after this callback; focus the
            // selected page after that restoration has completed.
            queueMicrotask(focusWorkbenchHeading);
            focusRequestRef.current = false;
          }
        }}
        destroyOnHidden
        closable
        title="Workbench navigation"
        className="aegis-navigation-drawer"
        size={288}
        styles={{ body: { padding: 0 } }}
      >
        {isMobile && <Sidebar
          activeTab={props.activeTab}
          setActiveTab={props.setActiveTab}
          onNavigate={handleNavigate}
          apiStatus={apiStatus}
          isMobileDrawer
        />}
      </Drawer>

      <Layout className="aegis-main-layout">
        <Header
          activeTab={props.activeTab}
          currentModelName={props.currentModelName}
          documentCount={props.documentCount}
          menuOpen={isMenuOpen}
          navigationId={isMobile ? "aegis-mobile-navigation" : "aegis-desktop-navigation"}
          apiStatus={apiStatus}
          onMenuToggle={handleMenuToggle}
        />
        <Content>
          <PageContainer activeTab={props.activeTab} pageTitle={TAB_LABELS[props.activeTab][1]} focusRequestRef={focusRequestRef} deferFocus={isMobile}>{props.children}</PageContainer>
        </Content>
      </Layout>
    </Layout>
  );
}
