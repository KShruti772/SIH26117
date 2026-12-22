import { apiFetch } from "./client";

export interface ApiReadiness {
  state: "checking" | "healthy" | "unavailable";
  label: string;
  detail: string;
}

export function interpretApiReadiness(response: unknown): ApiReadiness {
  if (response && typeof response === "object" && "status" in response && response.status === "ok") {
    return { state: "healthy", label: "API responding", detail: "The basic health endpoint reports ok. This does not verify subsystems, network isolation or security controls." };
  }
  return { state: "unavailable", label: "API status unknown", detail: "The health endpoint did not report the expected ok status." };
}

export interface SystemHealthResponse {
  status: string;
  services: {
    ai_runtime: "healthy" | "degraded";
    rag_engine: "healthy" | "unhealthy";
    vector_store: "healthy" | "unhealthy";
    sandbox: "protected";
    audit_ledger: "active" | "inactive";
  };
}

export const healthApi = {
  async getReadiness(): Promise<ApiReadiness> {
    return interpretApiReadiness(await apiFetch<unknown>("/health", { timeoutMs: 10000 }));
  },
  /**
   * GET /health
   * Retrieves live checks for all local system services.
   */
  async getHealth(): Promise<SystemHealthResponse> {
    return apiFetch<SystemHealthResponse>("/health?details=true", {
      method: "GET",
    });
  }
};
