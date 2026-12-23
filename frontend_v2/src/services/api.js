import { isKioskMode, kioskSession } from '../utils/workshopKiosk';
import axios from 'axios';
import { SHUTTERS_HOME } from '../utils/roleNavigation';

const API_BASE_URL = import.meta.env.VITE_API_URL || '/api';
const SAME_ORIGIN_API_BASE_URL = '/api';
export const getAccessToken = () => isKioskMode() ? kioskSession()?.token || '' : localStorage.getItem('token') || '';

const api = axios.create({
    baseURL: API_BASE_URL,
});

api.interceptors.request.use((config) => {
    const token = getAccessToken();
    if (!config.personalQueue && config.url?.startsWith('/v2/workshop/') && typeof window !== 'undefined'
        && (window.location.pathname === SHUTTERS_HOME || window.location.pathname.startsWith(SHUTTERS_HOME + '/'))) {
        config.params = { ...config.params, atelier_chef: 'VOLET_ROULANT' };
    }
    if (token) {
        config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
});

api.interceptors.response.use(
    (response) => response,
    async (error) => {
        const originalRequest = error?.config;
        const isNetworkError = error?.message === 'Network Error' && !error?.response;
        const canRetrySameOrigin = (
            isNetworkError &&
            originalRequest &&
            !originalRequest._sameOriginRetry &&
            originalRequest.baseURL !== SAME_ORIGIN_API_BASE_URL &&
            typeof window !== 'undefined'
        );

        if (canRetrySameOrigin) {
            originalRequest._sameOriginRetry = true;
            originalRequest.baseURL = SAME_ORIGIN_API_BASE_URL;
            return api(originalRequest);
        }

        const status = error?.response?.status;
        const url = error?.config?.url || '';
        if (status === 401 && !url.endsWith('/token') && originalRequest?.headers?.Authorization === `Bearer ${getAccessToken()}`) {
            sessionStorage.removeItem('mmg-kiosk-auth');
            delete api.defaults.headers.common['Authorization'];
            localStorage.removeItem('token');
            localStorage.removeItem('username');
            localStorage.removeItem('role');
            localStorage.removeItem('roles');
            localStorage.removeItem('stations');
            delete api.defaults.headers.common['Authorization'];
            window.dispatchEvent(new Event('mmg-auth-expired'));
        }
        return Promise.reject(error);
    }
);

export { API_BASE_URL };
export default api;
