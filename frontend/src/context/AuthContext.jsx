import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import authService from "../services/authService";

const AuthContext = createContext(null);

function getResponseUser(response) {
  return response?.user || response?.data?.user || null;
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  const setUserFromAuthResponse = useCallback(async (response) => {
    let nextUser = getResponseUser(response);

    if (!nextUser) {
      const currentSession = await authService.me();
      nextUser = getResponseUser(currentSession);
    }

    setUser(nextUser || null);
    return nextUser;
  }, []);

  useEffect(() => {
    let mounted = true;

    authService
      .me()
      .then((response) => {
        if (!mounted) return;
        setUser(getResponseUser(response));
      })
      .catch(() => {
        if (!mounted) return;
        setUser(null);
      })
      .finally(() => {
        if (mounted) {
          setLoading(false);
        }
      });

    return () => {
      mounted = false;
    };
  }, []);

  const value = useMemo(
    () => ({
      user,
      loading,
      isAuthenticated: Boolean(user),
      async developerLogin(payload) {
        const response = await authService.developerLogin(payload);
        await setUserFromAuthResponse(response);
        return response;
      },
      async adminLogin(payload) {
        const response = await authService.adminLogin(payload);
        await setUserFromAuthResponse(response);
        return response;
      },
      async requestLoginOtp(payload) {
        const response = await authService.requestLoginOtp(payload);
        return response;
      },
      async verifyLoginOtp(payload) {
        const response = await authService.verifyLoginOtp(payload);
        await setUserFromAuthResponse(response);
        return response;
      },
      async signup(payload) {
        const response = await authService.signup(payload);
        if (!response.verificationRequired && getResponseUser(response)) {
          setUser(getResponseUser(response));
        }
        return response;
      },
      async verifySignupEmail(payload) {
        const response = await authService.verifyEmail(payload);
        await setUserFromAuthResponse(response);
        return response;
      },
      async logout() {
        await authService.logout();
        setUser(null);
      },
      clearSession() {
        setUser(null);
      },
      async refreshUser() {
        const response = await authService.me();
        const nextUser = getResponseUser(response);
        setUser(nextUser);
        return nextUser;
      },
    }),
    [user, loading, setUserFromAuthResponse]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used within AuthProvider");
  }

  return context;
}
