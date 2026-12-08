import { app } from "@azure/functions";
import { authenticate, requireRole } from "../lib/auth.js";
import { handle, readJson } from "../lib/http.js";
import { getService, getStore } from "../lib/services.js";
import { AppError } from "../lib/types.js";

// Every function is "anonymous" at the platform level because we check the
// Auth0 access token ourselves (authenticate + requireRole).

// ---- Public ---------------------------------------------------------------

app.http("health", {
  route: "health",
  methods: ["GET"],
  authLevel: "anonymous",
  handler: handle("health", async () => ({ body: { status: "ok" } })),
});

app.http("ready", {
  route: "ready",
  methods: ["GET"],
  authLevel: "anonymous",
  handler: handle("ready", async () => {
    try {
      await getStore().ping();
      return { body: { status: "ready", database: "ok" } };
    } catch {
      return { status: 503, body: { status: "not ready", database: "unreachable" } };
    }
  }),
});

app.http("listModels", {
  route: "models",
  methods: ["GET"],
  authLevel: "anonymous",
  handler: handle("listModels", async () => ({ body: await getService().listModels() })),
});

// ---- Signed-in users ---------------------------------------------------------

app.http("availability", {
  route: "models/availability",
  methods: ["GET"],
  authLevel: "anonymous",
  handler: handle("availability", async ({ req }) => {
    const user = await authenticate(req.headers.get("authorization"));
    requireRole(user, "student", "staff");
    return { body: await getService().availability() };
  }),
});

// ---- Students ------------------------------------------------------------

app.http("reserve", {
  route: "reservations",
  methods: ["POST"],
  authLevel: "anonymous",
  handler: handle("reserve", async ({ req, correlationId }) => {
    const user = await authenticate(req.headers.get("authorization"));
    requireRole(user, "student");
    const { modelId } = await readJson<{ modelId?: string }>(req);
    if (!modelId) throw new AppError(400, "modelId is required");
    return { status: 201, body: await getService().reserve(user, modelId, correlationId) };
  }),
});

app.http("myLoans", {
  route: "reservations/mine",
  methods: ["GET"],
  authLevel: "anonymous",
  handler: handle("myLoans", async ({ req }) => {
    const user = await authenticate(req.headers.get("authorization"));
    requireRole(user, "student");
    return { body: await getService().myLoans(user) };
  }),
});

app.http("subscribe", {
  route: "subscriptions",
  methods: ["POST"],
  authLevel: "anonymous",
  handler: handle("subscribe", async ({ req }) => {
    const user = await authenticate(req.headers.get("authorization"));
    requireRole(user, "student");
    const { modelId } = await readJson<{ modelId?: string }>(req);
    if (!modelId) throw new AppError(400, "modelId is required");
    return { status: 201, body: await getService().subscribe(user, modelId) };
  }),
});

// ---- Staff ----------------------------------------------------------------

app.http("listLoans", {
  route: "loans",
  methods: ["GET"],
  authLevel: "anonymous",
  handler: handle("listLoans", async ({ req }) => {
    const user = await authenticate(req.headers.get("authorization"));
    requireRole(user, "staff");
    const status = req.query.get("status") ?? undefined;
    if (status && !["reserved", "collected", "returned"].includes(status)) throw new AppError(400, "Unknown status");
    return { body: await getService().listLoans(status as "reserved" | "collected" | "returned" | undefined) };
  }),
});

app.http("collect", {
  route: "loans/{id}/collect",
  methods: ["POST"],
  authLevel: "anonymous",
  handler: handle("collect", async ({ req, correlationId }) => {
    const user = await authenticate(req.headers.get("authorization"));
    requireRole(user, "staff");
    return { body: await getService().collect(user, req.params.id, correlationId) };
  }),
});

app.http("return", {
  route: "loans/{id}/return",
  methods: ["POST"],
  authLevel: "anonymous",
  handler: handle("return", async ({ req, correlationId }) => {
    const user = await authenticate(req.headers.get("authorization"));
    requireRole(user, "staff");
    return { body: await getService().returnDevice(user, req.params.id, correlationId) };
  }),
});
