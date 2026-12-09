import { useState } from "react";

const button = "rounded bg-blue-700 px-3 py-1 text-white disabled:opacity-50";

export function CreateGroup({ users, onCreate, onCancel, pending }) {
    const [name, setName] = useState("");
    const [members, setMembers] = useState([]);
    return (
        <form className="space-y-3 border-b p-4" onSubmit={(event) => {
            event.preventDefault();
            onCreate({ name, members });
        }}>
            <label className="block">
                Group name
                <input className="ml-2 rounded border p-1" maxLength={80} required
                    value={name} onChange={(event) => setName(event.target.value)} />
            </label>
            <fieldset className="max-h-40 overflow-auto">
                <legend>Members</legend>
                {users.map(({ username }) => (
                    <label key={username} className="block">
                        <input className="mr-2" type="checkbox" checked={members.includes(username)}
                            onChange={(event) => setMembers(event.target.checked
                                ? [...members, username]
                                : members.filter((member) => member !== username))} />
                        {username}
                    </label>
                ))}
            </fieldset>
            <div className="flex gap-3">
                <button className={button} disabled={pending || !name.trim() || !members.length}>Create group</button>
                <button type="button" onClick={onCancel}>Cancel</button>
            </div>
        </form>
    );
}

export function GroupMembers({ group, users, username, pending, onChange }) {
    const admin = group.admin === username;
    return (
        <details className="border-b px-4 py-2">
            <summary className="cursor-pointer">Members ({group.members.length})</summary>
            <ul className="my-2 space-y-1">
                {group.members.map((member) => (
                    <li key={member}>
                        {member}{member === group.admin ? " (admin)" : ""}
                        {admin && member !== username && (
                            <button type="button" disabled={pending} onClick={() => onChange("remove", member)}
                                className="ml-3 text-red-700 underline">Remove</button>
                        )}
                    </li>
                ))}
            </ul>
            <div className="flex flex-wrap gap-3">
                {admin && (
                    <form className="flex gap-2" onSubmit={(event) => {
                        event.preventDefault();
                        onChange("add", new FormData(event.currentTarget).get("member"));
                    }}>
                        <select name="member" aria-label="User to add" className="rounded border p-1" required>
                            <option value="">Select a user</option>
                            {users.filter((user) => !group.members.includes(user.username)).map(({ username }) => (
                                <option key={username}>{username}</option>
                            ))}
                        </select>
                        <button className={button} disabled={pending}>Add member</button>
                    </form>
                )}
                <button type="button" disabled={pending} onClick={() => onChange("leave")}
                    className="text-red-700 underline">Leave group</button>
            </div>
        </details>
    );
}
