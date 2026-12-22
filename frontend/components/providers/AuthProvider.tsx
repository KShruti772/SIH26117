"use client";

import React, { createContext, useContext, useState, useEffect, useRef } from "react";
import { authApi, User, UserLoginPayload } from "../../lib/api/auth";
import { getToken, clearToken } from "../../lib/security/token";

interface AuthContextType {
  user: User | null;
  loading: boolean;
  error: string | null;
  signingOut: boolean;
  login: (payload: UserLoginPayload) => Promise<void>;
  logout: () => void;
  refreshProfile: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const authOperation = useRef(0);
  const [signingOut, setSigningOut] = useState(false);
  const signOutPending = useRef(false);

  const refreshProfile = async () => {
    const token = getToken();
    try {
      const profile = await authApi.getProfile();
      if (!token || token !== getToken()) return;
      setUser(profile);
      setError(null);
    } catch (err: any) {
      if (!token || token !== getToken()) throw err;
      setUser(null);
      // If unauthorized, ensure storage token is scrubbed
      if (err.status === 401) {
        clearToken();
      }
      throw err;
    }
  };

  // Listen for global auth expiration event dispatched by apiFetch
  useEffect(() => {
    const handleExpired = () => {
      authOperation.current += 1;
      setUser(null);
      setError(null);
      setLoading(false);
    };

    if (typeof window !== "undefined") {
      window.addEventListener("aegis:auth_expired", handleExpired);
    }
    return () => {
      if (typeof window !== "undefined") {
        window.removeEventListener("aegis:auth_expired", handleExpired);
      }
    };
  }, []);

  // Hydrate session profile on page mount
  useEffect(() => {
    console.log("[AEGIS AUTH] App initialization started");
    const token = getToken();
    if (!token) {
      console.log("[AEGIS AUTH] No active token found in storage. Initialization completed.");
      setLoading(false);
      return;
    }

    console.log("[AEGIS AUTH] Token found. Restoring active profile...");

    // Keep authentication unresolved until the bounded API request settles.
    // Cleanup and operation identity prevent a stale restoration from replacing
    // a subsequent login/logout (including React's development effect replay).
    let cancelled = false;
    const operation = authOperation.current;
    const isCurrent = () => !cancelled && operation === authOperation.current;
    authApi.getProfile()
      .then((profile) => {
        if (!isCurrent() || token !== getToken()) return;
        setUser(profile);
        setError(null);
        console.log("[AEGIS AUTH] Session profile restored successfully.");
      })
      .catch((err) => {
        if (!isCurrent() || token !== getToken()) return;
        console.warn("[AEGIS AUTH] Session profile restoration failed:", err?.message || err);
        setUser(null);
        setError(err?.message || "Unable to restore your session.");
        if (err?.status === 401 || err?.status === 403) {
          clearToken();
        }
      })
      .finally(() => {
        if (!isCurrent()) return;
        console.log("[AEGIS AUTH] Auth initialization completed.");
        setLoading(false);
      });
    return () => { cancelled = true; };
  }, []);

  const login = async (payload: UserLoginPayload) => {
    authOperation.current += 1;
    setLoading(true);
    setError(null);
    try {
      await authApi.login(payload);
      await refreshProfile();
    } catch (err: any) {
      setError(err.message || "Authentication failed");
      throw err;
    } finally {
      setLoading(false);
    }
  };

  const logout = async () => {
    if (signOutPending.current) return;
    signOutPending.current = true;
    setSigningOut(true);
    authOperation.current += 1;
    try {
      await authApi.logout();
    } finally {
      setUser(null);
      setError(null);
      setSigningOut(false);
      signOutPending.current = false;
      if (typeof window !== "undefined" && !window.location.pathname.startsWith("/login")) {
        window.location.href = "/login";
      }
    }
  };

  return (
    <AuthContext.Provider value={{ user, loading, error, signingOut, login, logout, refreshProfile }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}
