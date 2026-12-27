#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createModelHubServer, SERVER_NAME, SERVER_VERSION } from "./server.js";

async function main(): Promise<void> {
  const { server, client } = createModelHubServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);

  const authMode = client.hasApiKey()
    ? "authenticated (MODELHUB_API_KEY detected)"
    : "zero-auth catalog/pricing mode (set MODELHUB_API_KEY to enable generation)";

  process.stderr.write(
    `[${SERVER_NAME}@${SERVER_VERSION}] connected via stdio | baseUrl=${client.baseUrl} | ${authMode}\n`
  );
}

main().catch((error: unknown) => {
  const message =
    error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.stderr.write(`[${SERVER_NAME}] fatal startup error: ${message}\n`);
  process.exit(1);
});
