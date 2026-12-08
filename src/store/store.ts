import { Device, DeviceModel, Loan, LoanStatus, Subscription } from "../lib/types.js";

/** A document plus the version tag the database gave it (Cosmos DB "_etag"). */
export interface Versioned<T> {
  doc: T;
  etag: string;
}

export interface LoanStore {
  ping(): Promise<void>;
  listModels(): Promise<DeviceModel[]>;
  getModel(id: string): Promise<DeviceModel | undefined>;
  listDevices(modelId?: string): Promise<Versioned<Device>[]>;
  getDevice(id: string, modelId: string): Promise<Versioned<Device> | undefined>;
  /** Saves the device only if nobody changed it since we read it. Returns false on a conflict. */
  replaceDeviceIfUnchanged(device: Device, etag: string): Promise<boolean>;
  createLoan(loan: Loan): Promise<void>;
  getLoan(id: string): Promise<Loan | undefined>;
  replaceLoan(loan: Loan): Promise<void>;
  listLoans(filter: { status?: LoanStatus; userId?: string }): Promise<Loan[]>;
  upsertSubscription(sub: Subscription): Promise<void>;
  listSubscriptions(modelId: string): Promise<Subscription[]>;
  deleteSubscription(sub: Subscription): Promise<void>;
}
