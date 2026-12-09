import { useEffect } from "react";
import { useUsersStore } from "../zustand/useUsersStore";
import { useChatReceiverStore } from "../zustand/useChatReceiverStore";
import { useAuthStore } from "../zustand/useAuthStore";

export default function ChatUsers({ groups, groupId, onGroupSelect, onDirectSelect, onCreate }) {
    const { users } = useUsersStore();
    const { chatReceiver, updateChatReceiver } = useChatReceiverStore();
    const { authName } = useAuthStore();

    useEffect(() => {
        if (!authName || !users.length || chatReceiver) return;
        const saved = sessionStorage.getItem("chat-selected-receiver-user") === authName
            ? sessionStorage.getItem("chat-selected-receiver")
            : null;
        const user = users.find(({ username }) => username === saved)
            || users.find(({ username }) => username !== authName);
        if (user) updateChatReceiver(user.username);
    }, [authName, chatReceiver, updateChatReceiver, users]);

    const selectUser = (username) => {
        updateChatReceiver(username);
        sessionStorage.setItem("chat-selected-receiver", username);
        sessionStorage.setItem("chat-selected-receiver-user", authName);
        onDirectSelect(username);
    };

    const row = "block w-full rounded-xl bg-blue-100 px-4 py-3 text-left break-words hover:bg-blue-200 aria-[current=true]:bg-blue-300";
    return (
        <nav aria-label="Conversations" className="space-y-2 p-3">
            <button type="button" onClick={onCreate} className="rounded bg-blue-700 px-3 py-2 text-white">
                New group
            </button>
            {groups.map((group) => (
                <button type="button" key={group._id} aria-current={groupId === group._id}
                    onClick={() => onGroupSelect(group._id)} className={row}>
                    {group.name} <span className="text-xs text-slate-700">Group</span>
                </button>
            ))}
            {users.map(({ _id, username }) => (
                <button type="button" key={_id || username} aria-current={!groupId && chatReceiver === username}
                    onClick={() => selectUser(username)} className={row}>
                    {username}
                </button>
            ))}
        </nav>
    );
}
