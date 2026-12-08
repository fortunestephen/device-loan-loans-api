import { Availability, Device, Loan } from "./types.js";

const DAY_MS = 24 * 60 * 60 * 1000;

/** The return date is fixed when the device is reserved: reservation time + loan length. */
export function dueDate(reservedAt: Date, loanDays: number): Date {
  return new Date(reservedAt.getTime() + loanDays * DAY_MS);
}

export function countAvailability(modelId: string, devices: Device[]): Availability {
  return {
    modelId,
    total: devices.length,
    available: devices.filter((d) => d.status === "available").length,
  };
}

/** Staff can only collect a reservation, and only return a device that was collected. */
export function canMoveTo(loan: Loan, next: "collected" | "returned"): boolean {
  if (next === "collected") return loan.status === "reserved";
  return loan.status === "collected";
}
