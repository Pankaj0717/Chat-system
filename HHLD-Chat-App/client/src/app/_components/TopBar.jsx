"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";

import { useAuthStore } from "../zustand/useAuthStore";

export function Avatar({ name }) {
    const initials = name.trim().split(/\s+/).slice(0, 2)
        .map((word) => Array.from(word)[0]).join("").toUpperCase();
    return <span className="avatar" aria-hidden="true">{initials}</span>;
}

export default function TopBar({ username, onLogout, signingOut, ghostPage, roomActive }) {
    const signedIn = useAuthStore((state) => Boolean(state.authName));
    const themeControl = useRef(null);

    useEffect(() => {
        const theme = localStorage.getItem("chat-theme") === "light" ? "light" : "dark";
        document.documentElement.dataset.theme = theme;
        themeControl.current.value = theme;
    }, []);

    function changeTheme(event) {
        const theme = event.target.value;
        document.documentElement.dataset.theme = theme;
        localStorage.setItem("chat-theme", theme);
    }

    return (
        <header className="top-bar">
            <span className="app-name">Chat</span>
            <div className="top-actions">
                {ghostPage ? !roomActive && <Link className="top-control" href={signedIn ? "/chat" : "/"}>Main chat</Link> :
                    <Link className="top-control" href="/ghost-rooms">Ghost Rooms</Link>}
                <select ref={themeControl} aria-label="Color theme" defaultValue="dark"
                    className="top-control" onChange={changeTheme}>
                    <option value="dark">Dark</option>
                    <option value="light">Light</option>
                </select>
                {username && (
                    <div className="top-account">
                        <Avatar name={username} />
                        <strong>{username}</strong>
                    </div>
                )}
                {onLogout && (
                    <button type="button" className="top-control" disabled={signingOut} onClick={onLogout}>
                        {signingOut ? "Logging out…" : "Log out"}
                    </button>
                )}
            </div>
        </header>
    );
}
