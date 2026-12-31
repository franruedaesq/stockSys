import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { apiFetch, getToken, setToken } from '../lib/api.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  const checkSession = useCallback(async () => {
    const token = getToken();
    try {
      const data = await apiFetch('/api/auth/me');
      setUser(data.user);
    } catch {
      if (token) setToken('');
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    checkSession();
    const onUnauth = () => {
      setToken('');
      setUser(null);
    };
    window.addEventListener('stocksys:unauthorized', onUnauth);
    return () => window.removeEventListener('stocksys:unauthorized', onUnauth);
  }, [checkSession]);

  const login = useCallback(async (userId, pin) => {
    const data = await apiFetch('/api/auth/login', {
      method: 'POST',
      body: { userId, pin }
    });
    setToken(data.token);
    setUser(data.user);
    return data.user;
  }, []);

  const logout = useCallback(async () => {
    const wasRemote = Boolean(user?.isRemote);
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // Ignore logout errors
    }
    setToken('');
    setUser(null);
    if (wasRemote && typeof window !== 'undefined') {
      window.location.href = '/__remote/logout';
    }
  }, [user]);

  return (
    <AuthContext.Provider value={{ user, loading, login, logout, refreshUser: checkSession }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
