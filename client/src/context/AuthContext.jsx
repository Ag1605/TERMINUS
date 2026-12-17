
import {
    useEffect,
    useState
} from "react";

import api from "../api/axios";
import AuthContext from "./AuthContextValue";



export const AuthProvider = ({ children }) => {
    const [user, setUser] = useState(null);
    const [loading, setLoading] = useState(true);

    // Check whether the user is already logged in
    useEffect(() => {
        const checkAuth = async () => {
            try {
                const response = await api.get("/api/auth/me");

                setUser(response.data.user);

            } catch {
                setUser(null);

            } finally {
                setLoading(false);
            }
        };

        checkAuth();
    }, []);

    // Register user
    const register = async (name, email, password) => {
        const response = await api.post(
            "/api/auth/register",
            { name, email, password }
        );

        setUser(response.data.user);

        return response.data;
    };

    // Login user
    const login = async (email, password) => {
        const response = await api.post(
            "/api/auth/login",
            { email, password }
        );

        setUser(response.data.user);

        return response.data;
    };

    // Logout user
    const logout = async () => {
        try {
            await api.post("/api/auth/logout");
        } finally {
            setUser(null);
        }
    };

    return (
        <AuthContext.Provider
            value={{
                user,
                loading,
                register,
                login,
                logout
            }}
        >
            {children}
        </AuthContext.Provider>
    );
};
