import React, { createContext, useContext, useState, useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import api, { setKioskSupervisorToken } from '../services/api';
import { isKioskMode, kioskSession } from '../utils/workshopKiosk';

const AuthContext = createContext();

export const AuthProvider = ({ children }) => {
    const queryClient = useQueryClient();
    const [user, setUser] = useState(null);
    const [loading, setLoading] = useState(true);
    const [supervisorUnlocked, setSupervisorUnlocked] = useState(false);
    const supervisorTimer = useRef(null);

    useEffect(() => {
        const kiosk = kioskSession();
        if (isKioskMode()) {
            if (kiosk?.token && kiosk.user) { setUser(kiosk.user); api.defaults.headers.common['Authorization'] = `Bearer ${kiosk.token}`; }
            setLoading(false); return;
        }
        const token = localStorage.getItem('token');
        if (token) {
            const username = localStorage.getItem('username') || 'Operator';
            const role = localStorage.getItem('role');
            const roles = JSON.parse(localStorage.getItem('roles') || '[]');
            const stations = JSON.parse(localStorage.getItem('stations') || '[]');
            const permissions = JSON.parse(localStorage.getItem('permissions') || '[]');
            const workshopOperatorEnabled = localStorage.getItem('mmg-workshop-operator') === '1';
            setUser({ username, role, roles: roles.length ? roles : [role], stations, permissions, workshopOperatorEnabled });
            api.defaults.headers.common['Authorization'] = `Bearer ${token}`;
        }
        setLoading(false);
    }, []);

    useEffect(() => {
        const handleAuthExpired = () => {
            queryClient.clear();
            setUser(null);
        };
        window.addEventListener('mmg-auth-expired', handleAuthExpired);
        return () => window.removeEventListener('mmg-auth-expired', handleAuthExpired);
    }, [queryClient]);

    const lockKioskSupervisor = () => {
        window.clearTimeout(supervisorTimer.current);
        setKioskSupervisorToken('');
        queryClient.removeQueries({ queryKey: ['workshop'] });
        setSupervisorUnlocked(false);
    };

    useEffect(() => {
        const expire = () => lockKioskSupervisor();
        window.addEventListener('mmg-supervisor-expired', expire);
        return () => {
            window.clearTimeout(supervisorTimer.current);
            window.removeEventListener('mmg-supervisor-expired', expire);
            setKioskSupervisorToken('');
        };
    }, [queryClient]);

    const unlockKioskSupervisor = async (password, signal) => {
        if (!user?.kiosk || !user.workshopOperatorEnabled) return false;
        const { data } = await api.post('/workshop-kiosk/supervisor-session', { password }, { signal });
        if (signal?.aborted || !data.access_token) return false;
        window.clearTimeout(supervisorTimer.current);
        setKioskSupervisorToken(data.access_token);
        setSupervisorUnlocked(true);
        supervisorTimer.current = window.setTimeout(lockKioskSupervisor, Math.max(0, data.expires_in - 3) * 1000);
        return true;
    };

    const login = async (username, pin) => {
        try {
            const formData = new FormData();
            formData.append('username', username);
            formData.append('password', pin); // API expects 'password' form field for OAuth2

            const res = await api.post('/token', formData);

            const { access_token, role, roles, stations, permissions, workshop_operator_enabled: workshopOperatorEnabled,
                workshop_operator_permissions: workshopOperatorPermissions } = res.data;
            const workspacePermissions = workshopOperatorEnabled ? workshopOperatorPermissions || [] : permissions || [];
            if (access_token) {
                queryClient.clear();
                const loggedInUser = { username, role, roles: roles || [role], stations: stations || [], permissions: workspacePermissions, workshopOperatorEnabled: Boolean(workshopOperatorEnabled) };
                localStorage.setItem('token', access_token);
                localStorage.setItem('username', username);
                localStorage.setItem('role', role);
                localStorage.setItem('roles', JSON.stringify(roles || [role]));
                localStorage.setItem('stations', JSON.stringify(stations || []));
                localStorage.setItem('permissions', JSON.stringify(workspacePermissions));
                localStorage.setItem('mmg-workshop-operator', workshopOperatorEnabled ? '1' : '0');

                api.defaults.headers.common['Authorization'] = `Bearer ${access_token}`;
                setUser(loggedInUser);
                return loggedInUser;
            }
        } catch (e) {
            console.error("Login failed", e);
        }
        return false;
    };

    const loginKiosk = async (pin, signal, operatorId) => {
        const { data } = await api.post('/workshop-kiosk/token', { pin, operator_id: operatorId }, { signal });
        if (signal?.aborted) throw new Error('Connexion annulée');
        const loggedInUser = { username: data.username, display_name: data.display_name, role: data.role, roles: data.roles, stations: data.stations, permissions: data.permissions, kiosk: true,
            workshopOperatorEnabled: Boolean(data.supervisor_operator) };
        await queryClient.cancelQueries();
        if (signal?.aborted) throw new Error('Connexion annulée');
        queryClient.clear();
        sessionStorage.setItem('mmg-workshop-kiosk', '1');
        sessionStorage.setItem('mmg-kiosk-auth', JSON.stringify({ token: data.access_token, user: loggedInUser }));
        api.defaults.headers.common['Authorization'] = `Bearer ${data.access_token}`;
        setUser(loggedInUser); return loggedInUser;
    };

    const logout = () => {
        lockKioskSupervisor();
        sessionStorage.removeItem('mmg-kiosk-auth');
        void queryClient.cancelQueries();
        queryClient.clear();
        localStorage.removeItem('token');
        localStorage.removeItem('username');
        localStorage.removeItem('role');
        localStorage.removeItem('roles');
        localStorage.removeItem('stations');
        localStorage.removeItem('permissions');
        localStorage.removeItem('mmg-workshop-operator');
        delete api.defaults.headers.common['Authorization'];
        setUser(null);
    };

    return (
        <AuthContext.Provider value={{ user, login, loginKiosk, logout, loading, supervisorUnlocked, unlockKioskSupervisor, lockKioskSupervisor }}>
            {!loading && children}
        </AuthContext.Provider>
    );
};

export const useAuth = () => useContext(AuthContext);
