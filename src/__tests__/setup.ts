// Never let a developer's real credentials or mode leak into the suite.
for (const key of ['MYITPROCESS_API_KEY', 'AUTH_MODE', 'MYITPROCESS_TOOL_TIERS', 'CONDUIT_S2S_SECRET']) delete process.env[key];
