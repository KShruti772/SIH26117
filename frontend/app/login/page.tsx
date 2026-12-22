"use client";

import React, { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Alert, Button, Card, Form, Input, Space, Tag, Typography } from "antd";
import { EyeInvisibleOutlined, EyeTwoTone, LockOutlined, SafetyCertificateOutlined } from "@ant-design/icons";
import { useAuth } from "../../components/providers/AuthProvider";

export default function LoginPage() {
  const { user, login, loading: authLoading } = useAuth();
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expiredNotice, setExpiredNotice] = useState(false);
  const submissionPending = useRef(false);

  useEffect(() => { if (!authLoading && user && !loading) router.replace("/"); }, [authLoading, user, loading, router]);
  useEffect(() => { setExpiredNotice(new URLSearchParams(window.location.search).get("expired") === "true"); }, []);

  const handleSubmit = async ({ username, password }: { username: string; password: string }) => {
    if (submissionPending.current || authLoading || user) return;
    submissionPending.current = true;
    setError(null); setExpiredNotice(false); setLoading(true);
    try { await login({ username: username.trim(), password }); }
    catch (err: unknown) {
      const apiError = err as { status?: number; detail?: unknown } | null;
      if (apiError?.status === 401) setError("Invalid username or password.");
      else if (apiError?.status === 400 && typeof apiError.detail === "string" && /\binactive\b/i.test(apiError.detail)) setError("Your account is inactive. Please contact your administrator.");
      else if (apiError?.status === 503 || apiError?.status === 0) setError("The AEGIS backend is unavailable. Please try again.");
      else if (apiError?.status === 504) setError("Sign-in timed out. Please try again.");
      else setError("Something went wrong while signing you in. Please try again.");
    } finally { submissionPending.current = false; setLoading(false); }
  };

  return <main className="aegis-login-page" style={{ background: "var(--background)", padding: "clamp(18px, 4vw, 40px)" }}><header className="aegis-login-header"><Space size={10}><span className="aegis-login-mark"><SafetyCertificateOutlined /></span><span><Typography.Text strong>AEGIS</Typography.Text><Typography.Text type="secondary">Sovereign AI Workbench</Typography.Text></span></Space><Tag>Organisation-managed deployment</Tag></header><section className="aegis-login-content"><Card className="w-full max-w-[480px]" styles={{ body: { padding: "clamp(24px, 5vw, 40px)" } }} style={{ borderColor: "var(--card-border)", background: "var(--panel-bg)", borderRadius: "var(--radius-lg)", boxShadow: "0 16px 48px rgba(0, 0, 0, .18)" }}><div className="aegis-login-intro" style={{ textAlign: "left", marginBottom: 32 }}><span className="aegis-login-lock"><LockOutlined /></span><Typography.Title level={1} style={{ fontSize: 32, letterSpacing: "-.03em" }}>Sign in</Typography.Title><Typography.Paragraph>Access your organisation&apos;s AI workspace.</Typography.Paragraph></div>{expiredNotice && <Alert className="mb-5" type="warning" showIcon title="Your session has expired. Please sign in again to continue." />}{error && <Alert className="mb-5" type="error" showIcon title={error} />}{loading || (!authLoading && !user) ? <Form style={{ marginTop: 24 }} disabled={loading} layout="vertical" requiredMark={false} onFinish={handleSubmit} autoComplete="on"><Form.Item name="username" label="Username" rules={[{ required: true, whitespace: true, message: "Please enter your username." }]}><Input autoComplete="username" placeholder="Enter your username" size="large" /></Form.Item><Form.Item name="password" label="Password" rules={[{ required: true, message: "Please enter your password." }]}><Input.Password autoComplete="current-password" placeholder="Enter your password" iconRender={(visible) => visible ? <EyeTwoTone /> : <EyeInvisibleOutlined />} size="large" /></Form.Item><Button htmlType="submit" type="primary" size="large" block loading={loading} disabled={loading}><span role="status" aria-live="polite">{loading ? "Signing in…" : "Sign in"}</span></Button></Form> : <p role="status" aria-live="polite">{authLoading ? "Restoring your session…" : "Redirecting to your workspace…"}</p>}<div className="aegis-login-footnote" style={{ flexWrap: "wrap", justifyContent: "flex-start", gap: "8px 20px", color: "var(--text-secondary)", fontSize: "var(--font-size-metadata)", borderColor: "var(--card-border)" }}><span>Local deployment</span><span>Account access</span><span>Organisation workspace</span></div></Card></section><footer className="aegis-login-footer" style={{ fontSize: "var(--font-size-metadata)", color: "var(--text-muted)" }}>AEGIS Sovereign AI Infrastructure</footer></main>;
}
