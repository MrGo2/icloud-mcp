# iCloud MCP in Docker

A Linux container can run the CLOUD backend for iCloud Mail, Calendar and Contacts. Even on Docker Desktop for Mac, the container cannot use macOS apps, EventKit or iCloud Drive. For local Apple services, use the [Mac setup](../README.md#quick-start).

## Docker MCP Catalog status

Checked on 19 December 2026. [Docker's contribution instructions](https://docs.docker.com/ai/mcp-catalog-and-toolkit/catalog/#contribute-an-mcp-server-to-the-catalog) direct publishers to [docker/mcp-registry](https://github.com/docker/mcp-registry). Docker archived that repository on 16 December 2026, so the documented pull request route is closed. We found no replacement submission route.

The [official catalog](https://hub.docker.com/r/mcp/docker-mcp-catalog/tags) contained 311 entries at the time of the check. None matched `MrGo2`, `mcp-icloud` or `icloud-mcp`. The digest of the checked `mcp/docker-mcp-catalog:latest` manifest was `sha256:43bc5175016b4661d413f025a93ecdf4561f6563a478b82298e56b4c4be6e337`.

## Build a local image

This shell command sends only the Dockerfile to Docker. It installs the published npm release at build time, runs as the unprivileged `node` user and defaults to read-only tools. No credentials or project files enter the build.

```sh
docker build -t icloud-mcp-local:3.6.1 - <<'DOCKERFILE'
FROM node:24-bookworm-slim
USER node
WORKDIR /home/node
RUN npm install --ignore-scripts --omit=dev --no-audit --no-fund mcp-icloud@3.6.1 \
    && npm cache clean --force
ENV USE_LOCAL_MODE=false READ_ONLY=true ICLOUD_PHOTOS_ENABLED=false
ENTRYPOINT ["node", "node_modules/mcp-icloud/index.js"]
DOCKERFILE
```

## Connect an MCP client

Configure a stdio client with the following server entry. Docker [keeps stdin open](https://docs.docker.com/engine/containers/run/#foreground-and-background) with `-i`. Leave the pseudo-terminal disabled so the client receives clean JSON-RPC output.

```json
{
  "mcpServers": {
    "icloud-cloud": {
      "command": "docker",
      "args": [
        "run", "--rm", "-i", "--read-only", "--cap-drop=ALL",
        "--security-opt=no-new-privileges",
        "--env", "ICLOUD_EMAIL", "--env", "ICLOUD_APP_PASSWORD",
        "--env", "ICLOUD_TIMEZONE", "icloud-mcp-local:3.6.1"
      ]
    }
  }
}
```

1. Start without credentials and call only `about`. Expect version 3.6.1 and CLOUD mode. The server registers 37 tools in read-only mode, including `set-mode`. Calls for local-only services return an error in CLOUD.
2. For account access, supply `ICLOUD_EMAIL` and an [app-specific password](troubleshooting.md#app-specific-password-cloud-mode) as `ICLOUD_APP_PASSWORD` through the environment of the process launching Docker. Keep the values out of the JSON, shell history and source control. Anyone with Docker daemon access can inspect container environment variables. Use only a trusted Docker host.
3. Set `ICLOUD_TIMEZONE` to your [IANA time zone](configuration.md) for local display. Restart the server and call `check-auth-status` before reading account data.

Docker's `--read-only` protects the container filesystem. The server's separate `READ_ONLY=true` setting filters write tools. Neither setting prevents private data from reaching your MCP client.

## Verification (3.6.1)

On 28 December 2026 we built the image above with the published npm package on Linux AMD64. We ran the container with a read-only filesystem, networking disabled and no credentials. The stdio handshake, `tools/list` and `about` confirmed version 3.6.1, CLOUD mode, 36 tools marked read-only and `set-mode`. This check covers startup and tool registration. Live iCloud authentication, a public image and Docker Catalog listing are outside its scope.
