// The program Claude starts. It speaks MCP on stdin and stdout, so nothing else may be printed there.
import { homedir } from "node:os"
import { join } from "node:path"
import { serveStdio } from "@modelcontextprotocol/server/stdio"
import { createServer } from "./mcp-server"

const dataDir = process.env.STAVE_DATA ?? join(homedir(), "Library/Application Support/stave")
void serveStdio(() => createServer(dataDir))
