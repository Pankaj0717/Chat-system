#!/usr/bin/env bash
set -euo pipefail

docker build -t chat-backend:verify backend
docker build -t chat-auth-backend:verify auth-backend
docker build -t chat-client:verify --build-arg NEXT_PUBLIC_API_URL=http://localhost:8080 \
    --build-arg NEXT_PUBLIC_AUTH_URL=http://localhost:8081 client
for image in chat-backend chat-auth-backend chat-client; do
    docker run --rm --entrypoint sh "$image:verify" -ec '
        found=$(find /app \( -name .env -o -name ".env.*" \) -print -quit)
        test -z "$found"
    '
done
