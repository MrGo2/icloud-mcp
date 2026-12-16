# Changelog

## [2.3.1](https://github.com/MrGo2/icloud-mcp/releases/tag/v2.3.1)

- CLOUD Contacts now checks that a contact belongs to an address book for the current account before reading, updating or deleting it. If an old URL stops working, run `search-contacts` again.
- The quick start includes read-only setup for Codex and Claude Code. The npm package includes the security policy.

## [2.3.0](https://github.com/MrGo2/icloud-mcp/releases/tag/v2.3.0)

- Start with `READ_ONLY=true` to expose 25 tools instead of the default 42.
- Select a local Mail account, page through calendar results and edit contacts. CLOUD contact updates are experimental.
- Thanks to @bobbygeo, @Niklas-P, @sirfergy, @fernando-augustop, @dlaporte, @jvdutrag and @tkolstee for contributions and regression cases. See [the release PR](https://github.com/MrGo2/icloud-mcp/pull/51).

## [2.2.3](https://github.com/MrGo2/icloud-mcp/releases/tag/v2.2.3)

- Moved local contact operations to the macOS Contacts framework.
- Fixed issues in Calendar, Mail, Reminders and regional settings.

[Earlier releases](https://github.com/MrGo2/icloud-mcp/releases)
