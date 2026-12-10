import { useEffect } from "react";
import { Avatar } from "./TopBar";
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

    function selectUser(username) {
        updateChatReceiver(username);
        sessionStorage.setItem("chat-selected-receiver", username);
        sessionStorage.setItem("chat-selected-receiver-user", authName);
        onDirectSelect(username);
    }

    const directUsers = users.some(({ username }) => username === authName)
        ? users : [{ username: authName }, ...users];

    return (
        <nav aria-label="Conversations" className="conversation-nav">
            <section aria-labelledby="direct-heading">
                <h2 id="direct-heading">Direct messages</h2>
                {directUsers.map(({ _id, username }) => (
                    <button type="button" key={_id || username} className="conversation-row"
                        aria-current={!groupId && chatReceiver === username} onClick={() => selectUser(username)}>
                        <Avatar name={username} />
                        <span>{username}{username === authName && " (You)"}</span>
                    </button>
                ))}
            </section>
            <section aria-labelledby="groups-heading">
                <div className="nav-heading">
                    <h2 id="groups-heading">Groups</h2>
                    <button type="button" onClick={onCreate} className="secondary">New group</button>
                </div>
                {groups.map((group) => (
                    <button type="button" key={group._id} className="conversation-row"
                        aria-current={groupId === group._id} onClick={() => onGroupSelect(group._id)}>
                        <Avatar name={group.name} />
                        <span>{group.name}</span>
                    </button>
                ))}
            </section>
        </nav>
    );
}
