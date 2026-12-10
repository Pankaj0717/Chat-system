# Ghost Rooms V1

Open **Ghost Rooms** from the sign-in screen or chat dashboard. Create a room with a guest nickname, an optional name and a lifetime of 15 minutes, 1 hour or 24 hours. Share the secure invitation link or full invitation code privately. You can also share the six-character room code for automatic joining. Guests choose their own nicknames and join without an account.

The host can burn the room for everyone. The participant list shows joined guest sessions, including temporarily disconnected guests. Leaving revokes that session. Host controls live in the browser tab. If the host leaves or reloads, the room stays available until it expires.

## Joining with a room code

Enter the room code and a nickname. The host browser automatically sends an encrypted invitation to the guest browser. Keep the host's room open and online for code joins. A suspended or closed tab cannot respond. Secure invitation links still work while the host is offline, until the room expires or is burned.

Each request uses ephemeral P-256 ECDH. HKDF derives a fresh AES-GCM key that wraps the invitation and binds it to the room, request and both public keys. The server relays public keys and ciphertext. The six-character code is a lookup value. Anyone who obtains or guesses it can join while the host is online. Redis rate-limits guesses across replicas, reserves codes atomically, expires each mapping with its room and removes the mapping on burn.

Automatic short-code exchange does not verify the other browser's identity. It protects the keys from passive observation, but a malicious server could substitute public keys and intercept the invitation. Use a secure invitation link shared through a trusted channel when server-independent key confidentiality matters.

## Implementation

- The existing chat API origin serves /ghost-rooms. The /ghost Socket.IO namespace shares the existing Socket.IO transport. Both replicas use the existing Redis instance and Pub/Sub channel.
- The browser generates a random 256-bit AES key. Each message uses AES-GCM with a fresh random 96-bit IV and authenticates the room and participant IDs as associated data.
- An invitation combines a room ID, an independent P-256 private signing key and the AES key. The browser sends the public signing key when creating a room. To join, it signs a short-lived, single-use server challenge bound to the room and nickname. The invitation link carries the private keys in its fragment, and the invitation code is the same material in pasteable form. Both private keys remain client-side.
- Each guest receives an independent random 256-bit bearer token. Redis stores the public invitation verifier and hashes of guest tokens. Invitation challenges expire within 60 seconds and are consumed atomically. Redis checks access, expiry, membership changes, message publication and termination atomically. TTL removes room state, and commands also check the absolute expiration using Redis time. Shared Redis limits apply to sends, creation, joins and socket connections. Each room allows up to 32 joined guests.
- Only live ciphertext is published. Ghost Room messages never enter MongoDB or Redis history. The tab holds its key, token and recent decrypted chat in memory. Reloading or leaving clears that local view. Messages missed while disconnected are unavailable.

## Security limitations

Use HTTPS outside localhost. The API, proxy and Redis infrastructure can observe metadata such as room names, guest nicknames, membership, timestamps, message sizes and traffic timing. The API and TLS terminator can observe signed join proofs and guest bearer tokens when clients send them. Treat infrastructure as sensitive and avoid logging request bodies or authorization headers.

Anyone holding an invitation can forward it or join until the room is full or ends. Participants share one key, so it cannot provide cryptographic proof of an individual's authorship. Membership changes do not rotate the key, and V1 has no forward secrecy. Burning stops server access but cannot erase messages or keys participants already recorded. Browser extensions, injected code, a modified frontend or a compromised device can access keys and plaintext. Fragments stay out of HTTP requests, but browsers, clipboard managers and messaging apps can retain copied invitations.

## EC2 release checks

Ghost Rooms use the existing frontend and API origins, backend port, Redis connection and Pub/Sub channel. No new application environment variables, host ports or AWS services are needed. Keep both replicas on the same Redis instance and channel. The existing Caddy frontend host must serve the Next.js /ghost-rooms page, and the API host must forward /ghost-rooms and the existing /socket.io/ transport to both backends. An API host that already proxies all paths needs no Caddy routing change. Keep HTTPS and WebSocket upgrades enabled.

If Redis uses a restricted ACL, allow the chat user to access the ghost:* key namespace and run EVAL, TIME, EXISTS, GET, SET, DEL, INCR and PEXPIRE, in addition to the existing PING, PUBLISH and SUBSCRIBE permissions and the existing channel ACL. The integration suite uses Redis 7. The anonymous request and connection limits use the direct peer address. Behind one Caddy instance, those limits are shared at the proxy; message limits are per guest session across replicas. Keep the backends private and avoid access-log customizations that record request bodies or bearer tokens.

## Local verification

Set GHOST_TEST_REDIS_URL to the URL of a disposable Redis 7 instance and run `npm --prefix backend test` from this directory. The existing CHAT_TEST_REAL_SERVICES=1 setting also runs the Ghost Rooms test on the local Redis default alongside the direct and group tests using real MongoDB and Redis. The frontend checks are `npm --prefix client run lint` and `npm --prefix client run build`.

