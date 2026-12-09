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

- Keep the existing `~/myapp/Caddyfile` and running `caddy` service.
  The release script discovers the Compose project, the application network it
  shares with Caddy, and Caddy's existing `/data` and `/config` volumes.
  If the running Caddy project label uses a different working directory,
  export its project name as `CHAT_COMPOSE_PROJECT` before invoking the script.
  Only Caddy publishes host ports. Its routing continues to use
  `backend-a`, `backend-b`, `auth-backend`, and `frontend` on the Docker
  network. Check that the Caddyfile uses port 8080 for both chat services,
  8081 for auth, and 3000 for the frontend. Set `CHAT_BACKEND_PORT` or
  `CHAT_AUTH_PORT` in `~/myapp/release.env` if the existing Caddyfile uses
  different chat or auth ports.
- Provision `~/myapp/runtime/auth.env` with the existing auth database URI
  and JWT signing secret. Provision `~/myapp/runtime/backend.env` with the
  existing chat database URI and Redis connection settings. Restrict file
  ownership to the deployment operator and use mode 0600. Preserve the
  existing JWT secret and databases so sessions and data remain usable.
  Runtime files live outside Docker build contexts. Both chat replicas read
  the same file. Set `CHAT_CLIENT_ORIGIN` to the allowed HTTPS origin or a
  comma-separated list on both services if the public origins differ from
  the in-code default.
- The chat services use the private auth endpoint at
  `http://auth-backend:8081` with the configured auth port.
  Match the two backends' `CHAT_REDIS_CHANNEL` values and permit that channel
  in the Redis user's ACL. The health check also needs Redis `PING`.
  Use separate Redis credentials or channels across environments.
- Verify HTTPS and WebSocket upgrades through the reverse proxy. Verify
  MongoDB permissions for the new group collections and indexes. Existing
  direct conversations need no data migration. Take a MongoDB backup and
  keep the original Compose files and their runtime inputs at their existing
  paths. The first release reads those paths from Caddy's Compose labels and
  pins the four existing application images by local image ID in
  `~/myapp/legacy-rollback` before stopping any service.
- Set `EC2_HOST_FINGERPRINT` from a trusted source and keep the existing
  EC2 SSH and Docker Hub credentials in GitHub secrets. Configure required
  reviewers for the `production` environment. Optional repository variables
  `NEXT_PUBLIC_API_URL` and `NEXT_PUBLIC_AUTH_URL` are public build inputs.
  Enable Docker Hub tag immutability for `^[0-9a-f]{40}$` on all three
  repositories. The workflow skips SHA tags that already exist.

## Release

Run the manual release workflow from `main` after approval. Its default
publishes the tested commit images without contacting EC2. Choose the
deployment option to activate a published release. Both chat replicas use
the same backend image for the commit SHA. The host pulls the three app
images, stops the four app containers together, and starts them with health
checks. Caddy keeps running with its existing image, network, HTTPS
configuration, and certificate volumes. The release resolves the Caddyfile
against `~/myapp` even though the Compose file lives under `releases/<sha>`.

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

With no prior SHA marker, a failed first release automatically restores
the application from the original Compose files and the pinned local legacy
images. Keep those files and image aliases available for manual rollback:

```bash
bash ~/myapp/releases/<current-sha>/deploy-release.sh ~/myapp <image-namespace> legacy
```

Both rollback paths leave Caddy and the database in place. The legacy release
lacks the new chat API authorization, so restrict ingress if restoring it
and prioritize rolling forward.
