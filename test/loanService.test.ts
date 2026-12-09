import { beforeEach, describe, expect, it } from "vitest";
import { LogOnlyPublisher } from "../src/events/publisher.js";
import { LoanService } from "../src/lib/loanService.js";
import { AppError, User } from "../src/lib/types.js";
import { MemoryStore } from "../src/store/memoryStore.js";

const NOW = new Date("2026-12-10T09:00:00Z");
const alice: User = { id: "auth0|alice", email: "alice@example.com", roles: ["student"] };
const bob: User = { id: "auth0|bob", email: "bob@example.com", roles: ["student"] };
const staff: User = { id: "auth0|sam", email: "sam@example.com", roles: ["staff"] };

let store: MemoryStore;
let events: LogOnlyPublisher;
let service: LoanService;

beforeEach(() => {
  store = new MemoryStore();
  events = new LogOnlyPublisher();
  service = new LoanService(store, events, 2, () => NOW);
  store.addModel({ id: "ipad", brand: "Apple", model: "iPad", category: "Tablet" });
  store.addModel({ id: "gopro", brand: "GoPro", model: "HERO12", category: "Camera" });
  store.addDevice({ id: "ipad-01", modelId: "ipad", assetTag: "TU-1", status: "available" });
  store.addDevice({ id: "ipad-02", modelId: "ipad", assetTag: "TU-2", status: "available" });
  store.addDevice({ id: "gopro-01", modelId: "gopro", assetTag: "TU-3", status: "available" });
});

async function expectError(promise: Promise<unknown>, status: number) {
  await expect(promise).rejects.toBeInstanceOf(AppError);
  await promise.catch((e: AppError) => expect(e.status).toBe(status));
}

describe("catalogue", () => {
  it("lists models sorted by brand, then model", async () => {
    const names = (await service.listModels()).map((m) => `${m.brand} ${m.model}`);
    expect(names).toEqual(["Apple iPad", "GoPro HERO12"]);
  });
});

describe("reserve", () => {
  it("reserves a device and sets the return date 2 days later", async () => {
    const loan = await service.reserve(alice, "ipad", "c1");
    expect(loan.status).toBe("reserved");
    expect(loan.dueAt).toBe("2026-12-12T09:00:00.000Z");
    expect(loan.userEmail).toBe("alice@example.com");
    expect(store.devices.get(loan.deviceId)!.doc.status).toBe("reserved");
  });

  it("reduces the available count", async () => {
    await service.reserve(alice, "ipad", "c1");
    const ipad = (await service.availability()).find((a) => a.modelId === "ipad");
    expect(ipad).toEqual({ modelId: "ipad", available: 1, total: 2 });
  });

  it("returns 409 when nothing is left", async () => {
    await service.reserve(alice, "gopro", "c1");
    await expectError(service.reserve(bob, "gopro", "c2"), 409);
  });

  it("returns 404 for an unknown model", async () => {
    await expectError(service.reserve(alice, "nope", "c1"), 404);
  });
});

describe("concurrent reservations", () => {
  it("never gives the same device to two students", async () => {
    // 10 students ask for an iPad at the same moment; only 2 exist.
    const students = Array.from({ length: 10 }, (_, i) => ({ ...alice, id: `auth0|s${i}` }));
    const results = await Promise.allSettled(students.map((s, i) => service.reserve(s, "ipad", `c${i}`)));

    const won = results.filter((r) => r.status === "fulfilled").map((r) => (r as PromiseFulfilledResult<any>).value);
    const lost = results.filter((r) => r.status === "rejected") as PromiseRejectedResult[];

    expect(won).toHaveLength(2);
    expect(new Set(won.map((l) => l.deviceId)).size).toBe(2);
    expect(lost).toHaveLength(8);
    expect(lost.every((r) => (r.reason as AppError).status === 409)).toBe(true);
    expect(store.loans.size).toBe(2);
  });

  it("the loser of a race moves on to the next free device", async () => {
    const [a, b] = await Promise.all([service.reserve(alice, "ipad", "c1"), service.reserve(bob, "ipad", "c2")]);
    expect(a.deviceId).not.toBe(b.deviceId);
  });
});

describe("collect and return", () => {
  it("records timestamps and sends confirmation events", async () => {
    const loan = await service.reserve(alice, "ipad", "c1");

    const collected = await service.collect(staff, loan.id, "c2");
    expect(collected.status).toBe("collected");
    expect(collected.collectedAt).toBe(NOW.toISOString());
    expect(store.devices.get(loan.deviceId)!.doc.status).toBe("onLoan");

    const returned = await service.returnDevice(staff, loan.id, "c3");
    expect(returned.status).toBe("returned");
    expect(returned.returnedAt).toBe(NOW.toISOString());
    expect(store.devices.get(loan.deviceId)!.doc.status).toBe("available");

    expect(events.published.map((e) => e.type)).toEqual(["loan.collected", "loan.returned"]);
    expect(events.published[0].recipients).toEqual(["alice@example.com"]);
  });

  it("will not return a device that was never collected", async () => {
    const loan = await service.reserve(alice, "ipad", "c1");
    await expectError(service.returnDevice(staff, loan.id, "c2"), 409);
  });

  it("will not collect the same loan twice", async () => {
    const loan = await service.reserve(alice, "ipad", "c1");
    await service.collect(staff, loan.id, "c2");
    await expectError(service.collect(staff, loan.id, "c3"), 409);
  });

  it("returns 404 for an unknown loan", async () => {
    await expectError(service.collect(staff, "missing", "c1"), 404);
  });
});

describe("waitlist", () => {
  it("emails subscribers when a device of that model is returned, then clears the list", async () => {
    const loan = await service.reserve(alice, "gopro", "c1");
    await service.subscribe(bob, "gopro");
    await service.subscribe(bob, "gopro"); // subscribing twice keeps one entry
    expect(store.subs.size).toBe(1);

    await service.collect(staff, loan.id, "c2");
    await service.returnDevice(staff, loan.id, "c3");

    const available = events.published.find((e) => e.type === "model.available");
    expect(available?.recipients).toEqual(["bob@example.com"]);
    expect(available?.correlationId).toBe("c3");
    expect(store.subs.size).toBe(0);
  });

  it("sends no waitlist event when nobody is waiting", async () => {
    const loan = await service.reserve(alice, "gopro", "c1");
    await service.collect(staff, loan.id, "c2");
    await service.returnDevice(staff, loan.id, "c3");
    expect(events.published.some((e) => e.type === "model.available")).toBe(false);
  });
});
