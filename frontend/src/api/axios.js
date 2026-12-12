import axios from 'axios';

export const API_BASE_URL = import.meta.env.VITE_API_URL
  ? import.meta.env.VITE_API_URL.replace(/\/+$/, '').replace(/\/api\/?$/, '')
  : import.meta.env.DEV
    ? 'http://localhost:5000'
    : '';

const instance = axios.create({
    baseURL: `${API_BASE_URL}/api`,
    withCredentials: true,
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
        if (error.response?.status === 401) {
            localStorage.removeItem('token');
            window.location.href = '/login';
        }
        return Promise.reject(error);
    }
);

export default instance;

