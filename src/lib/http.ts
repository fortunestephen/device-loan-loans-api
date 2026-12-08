import { HttpRequest, HttpResponseInit, InvocationContext } from "@azure/functions";
import { randomUUID } from "node:crypto";
import { log } from "./log.js";
import { AppError } from "./types.js";

export interface RequestInfo {
  req: HttpRequest;
  correlationId: string;
}

type Handler = (info: RequestInfo) => Promise<{ status?: number; body?: unknown }>;

/**
 * Wraps every HTTP function:
 *  - reuses the caller's x-correlation-id or makes a new one, and returns it
 *  - logs one structured line per request with the duration
 *  - turns AppError into the right status code; anything else is a 500
 */
export function handle(name: string, fn: Handler) {
  return async (req: HttpRequest, context: InvocationContext): Promise<HttpResponseInit> => {
    const correlationId = req.headers.get("x-correlation-id") ?? randomUUID();
    const started = Date.now();
    const headers = { "x-correlation-id": correlationId };

    try {
      const result = await fn({ req, correlationId });
      const status = result.status ?? 200;
      log.info("http.request", { name, status, correlationId, invocationId: context.invocationId, ms: Date.now() - started });
      return { status, jsonBody: result.body, headers };
    } catch (err) {
      if (err instanceof AppError) {
        log.warn("http.request", { name, status: err.status, error: err.message, correlationId, ms: Date.now() - started });
        return { status: err.status, jsonBody: { error: err.message }, headers };
      }
      log.error("http.request", { name, status: 500, error: String(err), correlationId, ms: Date.now() - started });
      return { status: 500, jsonBody: { error: "Something went wrong" }, headers };
    }
  };
}

export async function readJson<T>(req: HttpRequest): Promise<T> {
  try {
    return (await req.json()) as T;
  } catch {
    throw new AppError(400, "Body must be JSON");
  }
}
