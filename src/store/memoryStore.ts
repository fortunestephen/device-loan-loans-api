import { Device, DeviceModel, Loan, Subscription } from "../lib/types.js";
import { LoanStore, Versioned } from "./store.js";

/**
 * In-memory fake of the Cosmos DB store, used by the unit tests.
 * It copies Cosmos DB's ETag behaviour: every write gives the document a new
 * tag, and a conditional replace fails if the tag has changed.
 */
export class MemoryStore implements LoanStore {
  models = new Map<string, DeviceModel>();
  devices = new Map<string, Versioned<Device>>();
  loans = new Map<string, Loan>();
  subs = new Map<string, Subscription>();
  private version = 0;

  private nextTag() {
    this.version += 1;
    return `v${this.version}`;
  }

  /** Lets a test pause inside a write, so two requests really overlap. */
  async tick() {
    await new Promise((resolve) => setImmediate(resolve));
  }

  addModel(m: DeviceModel) {
    this.models.set(m.id, structuredClone(m));
  }

  addDevice(d: Device) {
    this.devices.set(d.id, { doc: structuredClone(d), etag: this.nextTag() });
  }

  async ping() {}

  async listModels() {
    return [...this.models.values()].map((m) => structuredClone(m));
  }

  async getModel(id: string) {
    const m = this.models.get(id);
    return m && structuredClone(m);
  }

  async listDevices(modelId?: string) {
    await this.tick();
    return [...this.devices.values()]
      .filter((v) => !modelId || v.doc.modelId === modelId)
      .map((v) => structuredClone(v));
  }

  async getDevice(id: string) {
    const v = this.devices.get(id);
    return v && structuredClone(v);
  }

  async replaceDeviceIfUnchanged(device: Device, etag: string) {
    await this.tick();
    const current = this.devices.get(device.id);
    if (!current || current.etag !== etag) return false;
    this.devices.set(device.id, { doc: structuredClone(device), etag: this.nextTag() });
    return true;
  }

  async createLoan(loan: Loan) {
    this.loans.set(loan.id, structuredClone(loan));
  }

  async getLoan(id: string) {
    const l = this.loans.get(id);
    return l && structuredClone(l);
  }

  async replaceLoan(loan: Loan) {
    this.loans.set(loan.id, structuredClone(loan));
  }

  async listLoans(filter: { status?: string; userId?: string }) {
    return [...this.loans.values()]
      .filter((l) => !filter.status || l.status === filter.status)
      .filter((l) => !filter.userId || l.userId === filter.userId)
      .map((l) => structuredClone(l));
  }

  async upsertSubscription(sub: Subscription) {
    this.subs.set(sub.id, structuredClone(sub));
  }

  async listSubscriptions(modelId: string) {
    return [...this.subs.values()].filter((s) => s.modelId === modelId);
  }

  async deleteSubscription(sub: Subscription) {
    this.subs.delete(sub.id);
  }
}
