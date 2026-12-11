# ChatGPT plugin source

`freeappstore-hosted/` contains the source of the private standalone Free App
Store plugin, version 0.1.1. Both MCP configuration formats request `read`,
`app_read` and `app_write`; neither requests code publishing, destructive app
operations or build-agent permissions. These are requested OAuth scopes, not
permission to bypass the user's explicit consent or the app's activation.

Publish changes through Plugin Creator, then verify the published package's
`mcp.json` and `.mcp.json`. Do not edit the installed plugin cache. Existing
connections require fresh consent to obtain newly requested scopes.

The standalone plugin and an App-backed connector can have different owning
configuration. Updating this package does not update a separate App-backed
connector or an existing token's permissions. Use `connection_permissions` and
the host's connection settings to inspect the connection actually in use.
