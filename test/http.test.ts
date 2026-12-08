import { describe, expect, it } from "vitest";
import { HttpRequest, InvocationContext } from "@azure/functions";
import { handle } from "../src/lib/http.js";
import { AppError } from "../src/lib/types.js";

const context = new InvocationContext({ invocationId: "test" });
const request = (headers: Record<string, string> = {}) =>
  new HttpRequest({ url: "http://localhost/api/test", method: "GET", headers });

describe("handle", () => {
  it("returns the body and a correlation id", async () => {
    const res = await handle("t", async () => ({ body: { ok: true } }))(request(), context);
    expect(res.status).toBe(200);
    expect(res.jsonBody).toEqual({ ok: true });
    expect((res.headers as Record<string, string>)["x-correlation-id"]).toMatch(/[0-9a-f-]{36}/);
  });

  it("keeps the caller's correlation id", async () => {
    const res = await handle("t", async () => ({}))(request({ "x-correlation-id": "abc-123" }), context);
    expect((res.headers as Record<string, string>)["x-correlation-id"]).toBe("abc-123");
  });

  it("maps AppError to its status code", async () => {
    const res = await handle("t", async () => {
      throw new AppError(403, "Requires role: staff");
    })(request(), context);
    expect(res.status).toBe(403);
    expect(res.jsonBody).toEqual({ error: "Requires role: staff" });
  });

  it("hides unexpected errors behind a 500", async () => {
    const res = await handle("t", async () => {
      throw new Error("database password is wrong");
    })(request(), context);
    expect(res.status).toBe(500);
    expect(res.jsonBody).toEqual({ error: "Something went wrong" });
  });
});
