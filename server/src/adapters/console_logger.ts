import type { Logger } from "../ports/logger.js";

export const consoleLogger: Logger = {
  info: (message) => console.log(`[pa] ${message}`),
  error: (message, error) => console.error(`[pa] ${message}:`, error),
};
