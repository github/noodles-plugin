# Bootstrap

When the user starts Bootstrap for a Noodle:

1. Use the supplied Noodle URL or `owner` and number. Add `owner_type: user`
   for a personal account. Ask for a locator if neither is supplied.
2. List `skill`, `mcp_config`, and `plugin` Context together. Compare the
   selected resources with what's already installed. In Copilot and Claude
   Code the plugin registers `noodles-remote`. Check its connection separately
   before proposing any MCP setup; don't add a duplicate. If `noodles-remote`
   is already registered and returns `re-authentication required`, `401`, or
   `403`, keep that registration and follow
   [Authentication and access errors](../SKILL.md#authentication-and-access-errors).
3. Request approval for each missing or changed resource. Install or update
   only explicitly approved resources through the host's supported mechanism.
   Pass each value unchanged as one argument or field, without shell
   interpolation. For `PLUGIN@MARKETPLACE`, use an already-registered marketplace.
4. Check what's active in this session. Report each resource as active,
   installed but not active, declined, unavailable, or failed. Continue with
   the usable resources.
