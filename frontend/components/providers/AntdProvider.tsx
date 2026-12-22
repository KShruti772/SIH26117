"use client";

import { App, ConfigProvider, theme } from "antd";

/** Shared Ant Design theme for the AEGIS sovereign workbench. */
export function AntdProvider({ children }: { children: React.ReactNode }) {
  return (
    <ConfigProvider
      theme={{
        algorithm: theme.darkAlgorithm,
        token: {
          colorPrimary: "#69a9ff",
          colorInfo: "#69a9ff",
          colorSuccess: "#43c59e",
          colorWarning: "#e7a94e",
          colorError: "#e06868",
          colorTextBase: "#edf3fa",
          colorBgBase: "#090d14",
          colorBgContainer: "#111a28",
          colorBgElevated: "#182335",
          colorBorder: "#29384a",
          colorBorderSecondary: "#1d2938",
          colorText: "#edf3fa",
          colorTextSecondary: "#a9b8c9",
          borderRadius: 8,
          borderRadiusLG: 12,
          controlHeight: 40,
          controlHeightLG: 44,
          lineHeight: 1.5,
          fontSize: 15,
          fontSizeSM: 12,
          controlHeightSM: 34,
          fontFamily: "var(--font-geist-sans), -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif",
        },
        components: {
          Button: { primaryShadow: "none", defaultShadow: "none", borderRadius: 8, primaryColor: "#090d14", fontWeight: 600 },
          Card: { paddingLG: 24, headerHeight: 56 },
          Menu: { darkItemBg: "#0c121d", darkSubMenuItemBg: "#0c121d", darkGroupTitleColor: "#8294aa", darkItemColor: "#a9b8c9", darkItemHoverBg: "#182335", darkItemSelectedBg: "#1c3453", darkItemSelectedColor: "#edf3fa", itemHeight: 42, itemBorderRadius: 8 },
          Table: { headerBg: "#0c121d", rowHoverBg: "#1b2a3e" },
          Tag: { defaultBg: "#182335", defaultColor: "#a9b8c9" },
        },
      }}
    >
      <App>
        {children}
      </App>
    </ConfigProvider>
  );
}
