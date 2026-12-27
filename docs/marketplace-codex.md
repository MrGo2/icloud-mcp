# iCloud MCP for Codex

This Git marketplace is maintained by MrGo2. Use a recent Codex CLI with `codex plugin` support (tested on 0.179.0). The bundled servers require macOS and Node.js 24 or newer with `npx` available on PATH. They use local Apple apps and may trigger macOS permission prompts. You do not need an iCloud password.

## Choose one plugin

| Plugin | What it adds | Best fit |
| --- | --- | --- |
| `daybook` | Five skills and the read-only server (37 tools) | Start here for briefings, inbox triage, meeting prep, reminders and follow-ups. |
| `icloud-mcp` | The full local server (66 tools) without skills | Choose this only if you want write access. Tools can send messages and delete events. |
| `daybook-skills` | The five skills without a server | Choose this if you already configured iCloud MCP in LOCAL mode. This leaves your existing server permissions unchanged. |

Avoid duplicate servers and skills. Both bundled servers pin `mcp-icloud@3.6.1`, start in LOCAL mode, leave iCloud credentials blank and disable Drive and Photos. For cloud access, use the [standalone setup](../README.md#installation).

## Install

Add the repository once and inspect its catalog.

```sh
codex plugin marketplace add MrGo2/icloud-mcp
codex plugin list -m icloud-mcp --available --json
```

Install one option. This example uses Daybook. For either alternative, replace the part before `@` with the chosen plugin name.

```sh
codex plugin add daybook@icloud-mcp
codex mcp list
```

Start a new Codex session. Ask it to run only `about` on the selected server and confirm LOCAL mode before accessing Apple data. With the skills-only option, check your existing server.

## Update

Refresh the Git catalog, then add the chosen plugin again to install its published version. Start a new session. A catalog refresh does not change the pinned npm version on its own.

```sh
codex plugin marketplace upgrade icloud-mcp
codex plugin add daybook@icloud-mcp
```

## Remove

Use the name you installed. Remove the catalog only if you no longer want it.

```sh
codex plugin remove daybook@icloud-mcp
codex plugin marketplace remove icloud-mcp
```

See [OpenAI’s plugin packaging guide](https://developers.openai.com/plugins/build/plugins) for portable manifests and repository marketplaces.
