"use client";

import React, { useState, useRef } from "react";
import { Alert, App, Button, Form, Input, Modal, Radio, Result, Space, Tag, Typography } from "antd";
import { KeyOutlined, LockOutlined, SendOutlined, CheckCircleOutlined, SafetyCertificateOutlined } from "@ant-design/icons";
import { ragApi, AccessRequestPayload, AccessRequestResponse } from "../../lib/api/rag";

interface AccessRequestModalProps {
  open: boolean;
  resourceId: string | null;
  resourceType?: "SOURCE_DOCUMENT" | "GENERATED_DOCUMENT" | "ARTIFACT" | "REPORT" | string;
  onClose: () => void;
  onSuccess?: (resp: AccessRequestResponse) => void;
}

export default function AccessRequestModal({
  open,
  resourceId,
  resourceType = "SOURCE_DOCUMENT",
  onClose,
  onSuccess
}: AccessRequestModalProps) {
  const { message } = App.useApp();
  const [form] = Form.useForm();
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submittedResponse, setSubmittedResponse] = useState<AccessRequestResponse | null>(null);

  const handleClose = () => {
    if (submittingRef.current) return;
    setSubmitError(null);
    form.resetFields();
    setSubmittedResponse(null);
    onClose();
  };

  const handleSubmit = async () => {
    if (!resourceId || submittingRef.current || submittedResponse) return;
    submittingRef.current = true;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const values = await form.validateFields();
      const payload: AccessRequestPayload = {
        resource_type: resourceType,
        permission: values.permission || "READ",
        reason: values.reason?.trim() || "Access requested for analytical review"
      };

      const resp = await ragApi.requestDocumentAccess(resourceId, payload);
      setSubmittedResponse(resp);
      message.success(resp.message || "Access request submitted.");
      if (onSuccess) onSuccess(resp);
    } catch (err: unknown) {
      const error = err as { errorFields?: unknown; message?: string };
      if (error?.errorFields) return; // Form validation feedback is supplied by Ant Design.
      const detail = error?.message || "Failed to submit access request.";
      setSubmitError(detail);
      message.error(detail);
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onCancel={handleClose}
      keyboard={!submitting}
      mask={{ closable: !submitting }}
      closable={!submitting}
      title={
        <div className="flex items-center space-x-2 text-slate-100">
          <LockOutlined className="text-amber-400 text-lg" />
          <span>Access Required</span>
        </div>
      }
      footer={
        submittedResponse ? (
          <Button type="primary" onClick={handleClose} className="bg-blue-600 font-semibold">
            Done
          </Button>
        ) : (
          <Space>
            <Button onClick={handleClose} disabled={submitting}>Cancel</Button>
            <Button
              type="primary"
              icon={<SendOutlined />}
              loading={submitting}
              disabled={submitting || !resourceId}
              onClick={handleSubmit}
              className="bg-amber-600 hover:bg-amber-500 font-semibold"
            >
              {submitting ? "Submitting request…" : "Submit Request"}
            </Button>
          </Space>
        )
      }
      className="aegis-modal bg-[#080d1a]"
    >
      {submittedResponse ? (
        <div className="py-4 text-center space-y-3" role="status" aria-live="polite">
          <div className="w-12 h-12 rounded-full bg-emerald-950/60 border border-emerald-500/60 flex items-center justify-center mx-auto text-emerald-400 text-2xl">
            <CheckCircleOutlined />
          </div>
          <Typography.Title level={4} className="!text-slate-100 !mb-1">
            Access Request Submitted
          </Typography.Title>
          <Typography.Paragraph className="text-slate-400 text-sm !mb-3">
            {submittedResponse.message || "Your access request has been securely forwarded to department reviewers for authorization."}
          </Typography.Paragraph>
          {submittedResponse.access_request_id && (
            <div className="p-3 bg-[#050811] border border-slate-800 rounded text-xs font-mono text-slate-300">
              <span className="text-slate-500 block text-[10px] uppercase">Tracking ID:</span>
              <span className="text-blue-400 font-bold">{submittedResponse.access_request_id}</span>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-4 py-2">
          <div className="p-3.5 bg-amber-950/20 border border-amber-800/40 rounded-lg text-amber-200/90 text-xs leading-relaxed">
            <div className="font-semibold flex items-center gap-1.5 mb-1 text-amber-300">
              <SafetyCertificateOutlined />
              Authorization Notice
            </div>
            You are requesting authorized access to a protected document resource. Please provide an operational justification for review.
          </div>

          {submitError && <Alert role="alert" type="error" showIcon title="Access request failed" description={submitError} />}
          {submitting && <p role="status" aria-live="polite">Submitting request…</p>}
          <Form disabled={submitting} onFinish={handleSubmit} form={form} layout="vertical" initialValues={{ permission: "READ", reason: "" }}>
            <Form.Item
              name="permission"
              label={<span className="text-xs font-semibold text-slate-300">Permission Level</span>}
              rules={[{ required: true, message: "Please select permission level" }]}
            >
              <Radio.Group className="w-full space-y-1.5">
                <Radio value="READ" className="text-slate-300 text-xs block">
                  <span className="font-semibold text-blue-400">READ:</span> View content and inspect grounded analysis
                </Radio>
                <Radio value="DOWNLOAD" className="text-slate-300 text-xs block">
                  <span className="font-semibold text-emerald-400">DOWNLOAD:</span> Export/download physical deliverable
                </Radio>
                <Radio value="USE_IN_RAG" className="text-slate-300 text-xs block">
                  <span className="font-semibold text-purple-400">USE_IN_RAG:</span> Ground AI questions against this resource
                </Radio>
              </Radio.Group>
            </Form.Item>

            <Form.Item
              name="reason"
              label={<span className="text-xs font-semibold text-slate-300">Reason / Justification</span>}
              rules={[
                { required: true, whitespace: true, message: "Please enter a reason for your request" },
                { max: 500, message: "Reason cannot exceed 500 characters" }
              ]}
            >
              <Input.TextArea
                rows={3}
                placeholder="Explain why you require access to this document (e.g., maintenance audit, safety inspection review)..."
                className="bg-[#050811] border-slate-700 text-slate-100 placeholder-slate-500"
                maxLength={500}
                showCount
              />
            </Form.Item>
          </Form>
        </div>
      )}
    </Modal>
  );
}
