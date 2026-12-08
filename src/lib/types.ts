export type Role = "student" | "staff";

export interface User {
  id: string; // Auth0 "sub"
  email: string;
  roles: Role[];
}

export interface DeviceModel {
  id: string;
  brand: string;
  model: string;
  category: string;
}

export type DeviceStatus = "available" | "reserved" | "onLoan";

export interface Device {
  id: string;
  modelId: string;
  assetTag: string;
  status: DeviceStatus;
  loanId?: string;
}

export type LoanStatus = "reserved" | "collected" | "returned";

export interface Loan {
  id: string;
  deviceId: string;
  assetTag: string;
  modelId: string;
  modelName: string;
  userId: string;
  userEmail: string;
  status: LoanStatus;
  reservedAt: string;
  dueAt: string;
  collectedAt?: string;
  collectedBy?: string;
  returnedAt?: string;
  returnedBy?: string;
}

export interface Subscription {
  id: string; // `${modelId}:${userId}`, so a user can only subscribe once per model
  modelId: string;
  userId: string;
  email: string;
  createdAt: string;
}

export interface Availability {
  modelId: string;
  available: number;
  total: number;
}

/** Thrown by the service layer. The HTTP layer turns it into a status code. */
export class AppError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}
