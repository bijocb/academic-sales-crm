import 'reflect-metadata';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createApp } from './bootstrap';
import { loadConfig } from './config';
import { resolveDatabaseEnv } from './db-env';

type Handler = (req: IncomingMessage, res: ServerResponse) => void;
let handler: Promise<Handler> | undefined;

/** Serverless entry (Vercel): one Nest app per warm instance, reused across requests. */
export default async function serverless(req: IncomingMessage, res: ServerResponse): Promise<void> {
  handler ??= (async () => {
    resolveDatabaseEnv();
    // Functions are frozen between requests: jobs run only via /internal/tick.
    process.env.WORKER_MODE = 'off';
    const app = await createApp(loadConfig());
    await app.init();
    return app.getHttpAdapter().getInstance() as Handler;
  })();
  try {
    (await handler)(req, res);
  } catch (e) {
    // A failed start (e.g. the database was still waking up) must not be cached: the next
    // request on this warm instance starts again instead of failing until it is recycled.
    handler = undefined;
    throw e;
  }
}
