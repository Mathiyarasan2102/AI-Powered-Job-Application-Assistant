import axios from 'axios';

const API_BASE_URL = import.meta.env.VITE_API_URL
  ? import.meta.env.VITE_API_URL.replace(/\/+$/, '').replace(/\/api\/?$/, '')
  : import.meta.env.DEV
    ? 'http://localhost:5000'
    : '';

const instance = axios.create({
    baseURL: `${API_BASE_URL}/api`,
    withCredentials: true,
    // AI generation legitimately takes 30–45s deployed (incl. cold start).
    // 55s fails the request cleanly in the browser just before Vercel's
    // 60s function cap kills it — a platform-killed request surfaces as
    // a misleading CORS/504 error instead of a readable timeout.
    timeout: 55000,
});

instance.interceptors.request.use(config => {
    const token = localStorage.getItem('token');
    if (token) {
        config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
});

instance.interceptors.response.use(
    (response) => response,
    (error) => {
        if (error.code === 'ECONNABORTED') {
            error.message = 'Request timed out — the AI took longer than usual. Please try again.';
        }
        if (error.response?.status === 401) {
            localStorage.removeItem('token');
            window.location.href = '/login';
        }
        return Promise.reject(error);
    }
);

export default instance;

