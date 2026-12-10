"use client";

import axios from "axios";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import TopBar from "./_components/TopBar";
import { useAuthStore } from "./zustand/useAuthStore";
import { initializeEncryption } from "./crypto/messages";

export default function Auth() {
    const router = useRouter();
    const { updateAuthName } = useAuthStore();
    const [username, setUsername] = useState("");
    const [password, setPassword] = useState("");
    const [showPassword, setShowPassword] = useState(false);
    const [pending, setPending] = useState("");
    const [error, setError] = useState("");
    const submitting = useRef(false);

    async function submit(event) {
        event.preventDefault();
        if (submitting.current) return;
        const action = event.nativeEvent.submitter?.value === "signup" ? "signup" : "login";
        submitting.current = true;
        setPending(action);
        setError("");

        try {
            const authUrl = process.env.NEXT_PUBLIC_AUTH_URL;
            const { data } = await axios.post(`${authUrl}/auth/${action}`,
                { username, password }, { withCredentials: true });
            if (action === "signup" && data.message === "Username already exists") {
                throw new Error(data.message);
            }
            await initializeEncryption(username, password, authUrl);
            updateAuthName(username);
            setPassword("");
            router.replace("/chat");
        } catch (failure) {
            setError(failure.response?.data?.message || failure.message ||
                (action === "signup" ? "Unable to sign up." : "Unable to log in."));
            submitting.current = false;
            setPending("");
        }
    }

    return (
        <div className="auth-shell">
            <TopBar />
            <main className="auth-main">
                <form method="post" className="auth-card" onSubmit={submit} aria-busy={Boolean(pending)}>
                    <h1>Log in or sign up</h1>
                    <label htmlFor="username">Username</label>
                    <input id="username" name="username" autoComplete="username" required
                        disabled={Boolean(pending)} value={username} onChange={(event) => setUsername(event.target.value)} />
                    <label htmlFor="password">Password</label>
                    <div className="password-field">
                        <input id="password" name="password" autoComplete="current-password" required
                            type={showPassword ? "text" : "password"} disabled={Boolean(pending)}
                            value={password} onChange={(event) => setPassword(event.target.value)} />
                        <button type="button" className="secondary" aria-controls="password"
                            onClick={() => setShowPassword(!showPassword)}>
                            {showPassword ? "Hide" : "Show"}<span className="sr-only"> password</span>
                        </button>
                    </div>
                    {error && <p className="error" role="alert">{error}</p>}
                    {pending && <p className="muted" role="status">
                        {pending === "login" ? "Logging in…" : "Creating your account…"}
                    </p>}
                    <div className="auth-actions">
                        <button name="action" value="login" type="submit" className="primary" disabled={Boolean(pending)}>
                            Log in
                        </button>
                        <button name="action" value="signup" type="submit" className="secondary" disabled={Boolean(pending)}>
                            Sign up
                        </button>
                    </div>
                </form>
            </main>
        </div>
    );
}
