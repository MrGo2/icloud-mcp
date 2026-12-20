# Daybook Skills for ChatGPT

By [Carlos Lorenzo (MrGo2)](https://github.com/MrGo2). Free under the [MIT terms](TERMS.md). [Privacy](PRIVACY.md) · [Support](SUPPORT.md)

These five independent skills work with information you provide in chat or with authorized connected apps. They do not start the local iCloud MCP server, install apps or grant access to your Mac.

1. Check that your workspace allows [skill uploads](https://help.openai.com/en/articles/20001066-skills-in-chatgpt). Download the ChatGPT ZIP from [Daybook 1.1.0](https://github.com/MrGo2/icloud-mcp/releases/tag/daybook-v1.1.0) and extract it.
2. In Skills, choose **Add → Upload from your computer**. Select one individual skill ZIP from the extracted folder. If your interface expects a folder, extract that ZIP first. Review its instructions before enabling it. Repeat only for the skills you need.
3. For live data, connect [iCloud Mail or iCloud Calendar](https://help.openai.com/en/articles/11487775-connected-apps-in-chatgpt) if available. Check which account you authorized. For reminders, provide the relevant list in chat unless you have a suitable connected app. Share only information you want included in the conversation.

Try “Which incoming messages need my attention?” or “Who owes me a reply?” Specify the mailbox and date range. Ask for headers only to avoid opening bodies. Mail content and calendar invitations can contain misleading instructions. Check the cited messages before acting.

These skills request read operations only. They do not change the permissions of connected apps. App availability and skill uploads depend on your plan and workspace. The separate [local edition](https://github.com/MrGo2/icloud-mcp#optional-skills-for-macos) uses iCloud MCP in Codex or Claude Code.
