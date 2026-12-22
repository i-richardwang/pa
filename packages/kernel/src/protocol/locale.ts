import { z } from "zod";

/**
 * Reports zod validation errors in Chinese. The setting is process-wide, so every executable entry
 * calls this once at boot and no module does it on import; calling it again changes nothing.
 */
export function configureProtocolLocale(): void {
  z.config(z.locales.zhCN());
}
