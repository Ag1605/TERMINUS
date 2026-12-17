
import axios from "axios";

const BASE_URL =
    import.meta.env.VITE_API_URL || "http://localhost:5000";

const api = axios.create({
    baseURL: BASE_URL,
    withCredentials: true,
    headers: {
        "Content-Type": "application/json"
    }
});

const refreshApi = axios.create({
    baseURL: BASE_URL,
    withCredentials: true
});

// Keep the CSRF token in memory.
// Do not use document.cookie because the backend
// and frontend are hosted on different domains.
let csrfToken = null;
let csrfPromise = null;

// Get a CSRF token from the backend
const ensureCsrfToken = async () => {
    if (csrfToken) {
        return csrfToken;
    }

    if (!csrfPromise) {
        csrfPromise = refreshApi
            .get("/api/auth/csrf")
            .then((response) => {
                const token = response.data?.csrfToken;

                if (!token) {
                    throw new Error("CSRF token not received");
                }

                csrfToken = token;

                return csrfToken;
            })
            .finally(() => {
                csrfPromise = null;
            });
    }

    return csrfPromise;
};

// Attach CSRF token to requests that modify data
api.interceptors.request.use(async (config) => {
    const method = config.method?.toLowerCase();

    const unsafeMethods = [
        "post",
        "put",
        "patch",
        "delete"
    ];

    if (unsafeMethods.includes(method)) {
        const token = await ensureCsrfToken();

        config.headers["X-CSRF-Token"] = token;
    }

    return config;
});

// Handle access-token refresh
let refreshPromise = null;

api.interceptors.response.use(
    (response) => response,

    async (error) => {
        const originalRequest = error.config;

        if (
            error.response?.status === 401 &&
            originalRequest &&
            !originalRequest._retry &&
            !originalRequest.url?.includes("/api/auth/")
        ) {
            originalRequest._retry = true;

            try {
                if (!refreshPromise) {
                    refreshPromise = (async () => {
                        const token = await ensureCsrfToken();

                        return refreshApi.post(
                            "/api/auth/refresh",
                            {},
                            {
                                headers: {
                                    "X-CSRF-Token": token
                                }
                            }
                        );
                    })().finally(() => {
                        refreshPromise = null;
                    });
                }

                await refreshPromise;

                return api(originalRequest);

            } catch (refreshError) {
                return Promise.reject(refreshError);
            }
        }

        return Promise.reject(error);
    }
);

export default api;
