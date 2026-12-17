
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

// Read a browser cookie
const getCookie = (name) => {
    const cookies = document.cookie.split("; ");

    const cookie = cookies.find((item) =>
        item.startsWith(`${name}=`)
    );

    return cookie ? cookie.substring(name.length + 1) : null;
};

// Obtain CSRF token if it does not exist
const ensureCsrfToken = async () => {
    let token = getCookie("csrfToken");

    if (!token) {
        await refreshApi.get("/api/auth/csrf");
        token = getCookie("csrfToken");
    }

    if (!token) {
        throw new Error("Could not obtain CSRF token");
    }

    return token;
};

// Automatically attach CSRF header to unsafe requests
api.interceptors.request.use(async (config) => {
    const method = config.method?.toLowerCase();

    const unsafeMethods = ["post", "put", "patch", "delete"];

    if (unsafeMethods.includes(method)) {
        const token = await ensureCsrfToken();

        config.headers["X-CSRF-Token"] = token;
    }

    return config;
});

let refreshPromise = null;

// Automatically refresh expired access tokens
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
                        const csrfToken = await ensureCsrfToken();

                        return refreshApi.post(
                            "/api/auth/refresh",
                            {},
                            {
                                headers: {
                                    "X-CSRF-Token": csrfToken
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
