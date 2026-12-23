-- Keys issued under the plugin's own default of 10 requests a day take the service's limit and
-- start a fresh window. Any other limit was set on purpose and stays.
UPDATE "apikey"
SET "rateLimitTimeWindow" = 60000,
    "rateLimitMax" = 120,
    "requestCount" = 0,
    "lastRequest" = NULL
WHERE "rateLimitTimeWindow" = 86400000 AND "rateLimitMax" = 10;
