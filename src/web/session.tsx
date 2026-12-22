"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api } from "./lib/api";
import type { PublicUser } from "./lib/types";

/**
 * Who is signed in, for every screen.
 *
 * The session itself is an httpOnly cookie that JavaScript cannot read, so the
 * only way to know is to ask the API (`GET /api/me`). That happens once, here.
 */

type SessionState =
  { status: "loading"; user: null } | { status: "anonymous"; user: null } | { status: "signed-in"; user: PublicUser };

interface SessionValue {
  status: SessionState["status"];
  user: PublicUser | null;
  /** Call after login, signup or a profile change, with the user the API returned. */
  setUser: (user: PublicUser) => void;
  logout: () => Promise<void>;
}

const SessionContext = createContext<SessionValue | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<SessionState>({ status: "loading", user: null });

  useEffect(() => {
    let cancelled = false;
    api
      .me()
      .then((user) => !cancelled && setState({ status: "signed-in", user }))
      .catch(() => !cancelled && setState({ status: "anonymous", user: null }));
    return () => {
      cancelled = true;
    };
  }, []);

  const setUser = useCallback((user: PublicUser) => setState({ status: "signed-in", user }), []);
  const logout = useCallback(async () => {
    await api.logout().catch(() => undefined);
    setState({ status: "anonymous", user: null });
  }, []);

  const value = useMemo<SessionValue>(
    () => ({ status: state.status, user: state.user, setUser, logout }),
    [state, setUser, logout],
  );
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error("useSession must be used inside <SessionProvider>");
  return value;
}
