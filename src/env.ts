/**
 * Loads .env. Import this before anything that reads process.env.
 * dotenv must stay quiet: in stdio mode, stdout carries the MCP protocol.
 */
import { config } from 'dotenv';

config({ quiet: true });
