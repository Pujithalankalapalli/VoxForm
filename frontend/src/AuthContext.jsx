import { createContext, useContext, useMemo, useState } from "react";
import { clearToken, decodeToken, getToken, isTokenExpired, setToken } from "./utils/auth";

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [token, setTokenState] = useState(() => {
    const existing = getToken();
    if (!existing || isTokenExpired(existing)) {
      clearToken();
      return null;
    }
    return existing;
  });

  const user = useMemo(() => decodeToken(token), [token]);

  const value = useMemo(
    () => ({
      token,
      user,
      isAuthenticated: Boolean(token),
      isAdmin: (user?.role || "").toLowerCase() === "admin",
      login: (nextToken) => {
        setToken(nextToken);
        setTokenState(nextToken);
      },
      logout: () => {
        clearToken();
        setTokenState(null);
      },
    }),
    [token, user],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used inside AuthProvider");
  }
  return ctx;
}
