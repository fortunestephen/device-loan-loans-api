import { Container, CosmosClient } from "@azure/cosmos";
import { DefaultAzureCredential } from "@azure/identity";
import { config } from "../lib/config.js";
import { Device, DeviceModel, Loan, Subscription } from "../lib/types.js";
import { LoanStore, Versioned } from "./store.js";

// Containers and their partition keys (created by infra/main.bicep):
//   deviceModels /id, devices /modelId, loans /id, subscriptions /modelId

type CosmosDoc = { _etag?: string; _rid?: string; _self?: string; _ts?: number; _attachments?: string };

/** Removes the system properties Cosmos DB adds to every document. */
function clean<T>(item: T & CosmosDoc): T {
  const { _etag, _rid, _self, _ts, _attachments, ...doc } = item;
  return doc as T;
}

export class CosmosStore implements LoanStore {
  private models: Container;
  private devices: Container;
  private loans: Container;
  private subs: Container;
  private client: CosmosClient;

  constructor() {
    // No keys: the Function App signs in with its managed identity.
    this.client = new CosmosClient({ endpoint: config.cosmosEndpoint(), aadCredentials: new DefaultAzureCredential() });
    const db = this.client.database(config.cosmosDatabase());
    this.models = db.container("deviceModels");
    this.devices = db.container("devices");
    this.loans = db.container("loans");
    this.subs = db.container("subscriptions");
  }

  async ping() {
    await this.models.read();
  }

  async listModels() {
    const { resources } = await this.models.items
      .query<DeviceModel & CosmosDoc>("SELECT * FROM c ORDER BY c.brand, c.model")
      .fetchAll();
    return resources.map(clean);
  }

  async getModel(id: string) {
    const { resource } = await this.models.item(id, id).read<DeviceModel & CosmosDoc>();
    return resource && clean(resource);
  }

  async listDevices(modelId?: string) {
    const query = modelId
      ? { query: "SELECT * FROM c WHERE c.modelId = @m", parameters: [{ name: "@m", value: modelId }] }
      : { query: "SELECT * FROM c" };
    const { resources } = await this.devices.items.query<Device & CosmosDoc>(query).fetchAll();
    return resources.map((r): Versioned<Device> => ({ doc: clean(r), etag: r._etag! }));
  }

  async getDevice(id: string, modelId: string) {
    const { resource } = await this.devices.item(id, modelId).read<Device & CosmosDoc>();
    return resource && { doc: clean(resource), etag: resource._etag! };
  }

  async replaceDeviceIfUnchanged(device: Device, etag: string) {
    try {
      await this.devices
        .item(device.id, device.modelId)
        .replace(device, { accessCondition: { type: "IfMatch", condition: etag } });
      return true;
    } catch (err: any) {
      if (err.code === 412) return false; // Precondition failed: someone else changed it first
      throw err;
    }
  }

  async createLoan(loan: Loan) {
    await this.loans.items.create(loan);
  }

  async getLoan(id: string) {
    try {
      const { resource } = await this.loans.item(id, id).read<Loan & CosmosDoc>();
      return resource && clean(resource);
    } catch (err: any) {
      if (err.code === 404) return undefined;
      throw err;
    }
  }

  async replaceLoan(loan: Loan) {
    await this.loans.item(loan.id, loan.id).replace(loan);
  }

  async listLoans(filter: { status?: string; userId?: string }) {
    const where: string[] = [];
    const parameters: { name: string; value: string }[] = [];
    if (filter.status) {
      where.push("c.status = @s");
      parameters.push({ name: "@s", value: filter.status });
    }
    if (filter.userId) {
      where.push("c.userId = @u");
      parameters.push({ name: "@u", value: filter.userId });
    }
    const query = `SELECT * FROM c ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY c.reservedAt DESC`;
    const { resources } = await this.loans.items.query<Loan & CosmosDoc>({ query, parameters }).fetchAll();
    return resources.map(clean);
  }

  async upsertSubscription(sub: Subscription) {
    await this.subs.items.upsert(sub);
  }

  async listSubscriptions(modelId: string) {
    const { resources } = await this.subs.items
      .query<Subscription & CosmosDoc>({ query: "SELECT * FROM c WHERE c.modelId = @m", parameters: [{ name: "@m", value: modelId }] })
      .fetchAll();
    return resources.map(clean);
  }

  async deleteSubscription(sub: Subscription) {
    await this.subs.item(sub.id, sub.modelId).delete();
  }
}
