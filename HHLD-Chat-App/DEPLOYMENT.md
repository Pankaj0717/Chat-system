# Chat release and rollback

## Local verification

Use Node.js 24 and Docker Compose v2. Install the locked dependencies in
`backend`, `auth-backend`, `client`, and `api-gateway` with `npm ci`.
From this directory, run `npm --prefix backend test` and
`npm --prefix client run lint`. Set `CHAT_TEST_REAL_SERVICES=1` to start
two backend processes against disposable loopback MongoDB 7 and Redis 7.
The suite uses a randomly named database and Pub/Sub channel. Run
`bash verify-images.sh` to build and inspect the three application images.

For a local Compose stack, supply the auth and chat environment files using
`AUTH_ENV_FILE` and `BACKEND_ENV_FILE`, or use the respective service's
local `.env` file. The host frontend ports are 3000 and 3001. Both builds
use one auth URL and one chat URL, and backend ports 8080 and 8084 expose
the matching chat image. Both chat instances need the same MongoDB database,
Redis broker, and channel to exchange events.

## Prepare EC2 before the first SHA release

- Match the existing Compose project name to `myapp`, or set
  `CHAT_COMPOSE_PROJECT` for the SSH session before running the release script.
  Confirm host ports 8080, 8084, 8081, 3000, and 3001 and the reverse proxy's
  network path. Production ports bind to loopback by default. If the proxy
  runs outside the host network, set `CHAT_BIND_ADDRESS` to an appropriate
  private address in `~/myapp/release.env`.
- Provision `~/myapp/runtime/auth.env` with the existing auth database URI
  and JWT signing secret. Provision `~/myapp/runtime/backend.env` with the
  existing chat database URI and Redis connection settings. Restrict file
  ownership to the deployment operator and use mode 0600. Preserve the
  existing JWT secret and databases so sessions and data remain usable.
  Runtime files live outside Docker build contexts. Both chat replicas read
  the same file. Set `CHAT_CLIENT_ORIGIN` to the allowed HTTPS origin or a
  comma-separated list on both services if the public origins differ from
  the in-code default.
- The chat service defaults to the private Compose endpoint
  `http://auth-backend:8081`. Set `AUTH_SERVICE_URL` in
  `~/myapp/release.env` when the auth service lives outside that network.
  Match the two backends' `CHAT_REDIS_CHANNEL` values and permit that channel
  in the Redis user's ACL. The health check also needs Redis `PING`.
  Use separate Redis credentials or channels across environments.
- Verify HTTPS and WebSocket upgrades through the reverse proxy. Verify
  MongoDB permissions for the new group collections and indexes. Existing
  direct conversations need no data migration. Take a MongoDB backup and
  keep the existing Compose file and all running image digests for the first
  rollback. Keep a digest-pinned copy of the old Compose stack runnable.
- Set `EC2_HOST_FINGERPRINT` from a trusted source and keep the existing
  EC2 SSH and Docker Hub credentials in GitHub secrets. Configure required
  reviewers for the `production` environment. Optional repository variables
  `NEXT_PUBLIC_API_URL` and `NEXT_PUBLIC_AUTH_URL` are public build inputs.
  Enable Docker Hub tag immutability for `^[0-9a-f]{40}$` on all three
  repositories. The workflow skips SHA tags that already exist.

## Release

Run the manual release workflow from `main` after approval. Its default
publishes the tested commit images without contacting EC2. Choose the
deployment option to activate a published release. Both chat replicas and
both frontends use the same release SHA. The host pulls the complete release,
stops the routed stack, then starts all five containers and waits for
readiness. This is a maintenance-window cutover. The auth and chat health
checks cover MongoDB and Redis dependencies, and the frontend checks HTTP.

Smoke-test sign-in, a WebSocket connection to both backends, direct history
and sending, group creation and delivery, member removal, and denied access.
Ask users with an open pre-release chat tab to reload the page.

## Rollback

A failed health check stops the attempted release and restores the last
successful SHA recorded in `~/myapp/current-release`. For a manual rollback
after a successful SHA deployment, invoke the retained release script with
the previous SHA:

```bash
bash ~/myapp/releases/<previous-sha>/deploy-release.sh ~/myapp <image-namespace> <previous-sha>
```

For the first SHA release, use the archived digest-pinned Compose file if
there is no prior SHA marker. Stop the failed release before restarting the
archived stack. Keep MongoDB and Redis data and all group collections intact.
The legacy release lacks the new chat API authorization, so restrict ingress
if restoring that release and prioritize rolling forward.
