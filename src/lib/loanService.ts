import { randomUUID } from "node:crypto";
import { EventPublisher } from "../events/publisher.js";
import { LoanStore } from "../store/store.js";
import { canMoveTo, countAvailability, dueDate } from "./loanRules.js";
import { log } from "./log.js";
import { AppError, Availability, Loan, Subscription, User } from "./types.js";

export class LoanService {
  constructor(
    private store: LoanStore,
    private events: EventPublisher,
    private loanDays: number,
    private now: () => Date = () => new Date(),
  ) {}

  /**
   * Sorted here rather than in the query: Cosmos DB needs a composite index
   * to ORDER BY two fields, and the catalogue is small.
   */
  async listModels() {
    const models = await this.store.listModels();
    return models.sort((a, b) => a.brand.localeCompare(b.brand) || a.model.localeCompare(b.model));
  }

  async availability(): Promise<Availability[]> {
    const [models, devices] = await Promise.all([this.store.listModels(), this.store.listDevices()]);
    return models.map((m) => countAvailability(m.id, devices.filter((d) => d.doc.modelId === m.id).map((d) => d.doc)));
  }

  /**
   * Reserves one available device of the model for the student.
   *
   * Concurrency: two students can ask for the last device at the same moment.
   * Each device document has an ETag. We only save the "reserved" status if the
   * ETag is still the one we read, so only one request can win a given device.
   * The loser moves on to the next available device, or gets 409 if none are left.
   */
  async reserve(user: User, modelId: string, correlationId: string): Promise<Loan> {
    const model = await this.store.getModel(modelId);
    if (!model) throw new AppError(404, "Device model not found");

    const candidates = (await this.store.listDevices(modelId)).filter((d) => d.doc.status === "available");

    for (const { doc: device, etag } of candidates) {
      const reservedAt = this.now();
      const loan: Loan = {
        id: randomUUID(),
        deviceId: device.id,
        assetTag: device.assetTag,
        modelId,
        modelName: `${model.brand} ${model.model}`,
        userId: user.id,
        userEmail: user.email,
        status: "reserved",
        reservedAt: reservedAt.toISOString(),
        dueAt: dueDate(reservedAt, this.loanDays).toISOString(),
      };

      const won = await this.store.replaceDeviceIfUnchanged({ ...device, status: "reserved", loanId: loan.id }, etag);
      if (!won) {
        log.info("reserve.conflict", { correlationId, deviceId: device.id });
        continue;
      }
      await this.store.createLoan(loan);
      log.info("reserve.ok", { correlationId, loanId: loan.id, deviceId: device.id, userId: user.id });
      return loan;
    }

    throw new AppError(409, "No devices of this model are available");
  }

  myLoans(user: User) {
    return this.store.listLoans({ userId: user.id });
  }

  listLoans(status?: "reserved" | "collected" | "returned") {
    return this.store.listLoans({ status });
  }

  async collect(staff: User, loanId: string, correlationId: string): Promise<Loan> {
    const loan = await this.loadLoan(loanId, "collected");
    loan.status = "collected";
    loan.collectedAt = this.now().toISOString();
    loan.collectedBy = staff.email || staff.id;

    await this.setDevice(loan, "onLoan");
    await this.store.replaceLoan(loan);
    await this.events.publish({
      type: "loan.collected",
      correlationId,
      occurredAt: loan.collectedAt,
      modelName: loan.modelName,
      recipients: [loan.userEmail],
      loan: { id: loan.id, assetTag: loan.assetTag, dueAt: loan.dueAt, collectedAt: loan.collectedAt },
    });
    return loan;
  }

  async returnDevice(staff: User, loanId: string, correlationId: string): Promise<Loan> {
    const loan = await this.loadLoan(loanId, "returned");
    loan.status = "returned";
    loan.returnedAt = this.now().toISOString();
    loan.returnedBy = staff.email || staff.id;

    await this.setDevice(loan, "available");
    await this.store.replaceLoan(loan);
    await this.events.publish({
      type: "loan.returned",
      correlationId,
      occurredAt: loan.returnedAt,
      modelName: loan.modelName,
      recipients: [loan.userEmail],
      loan: { id: loan.id, assetTag: loan.assetTag, dueAt: loan.dueAt, returnedAt: loan.returnedAt },
    });

    // Tell everyone on the waitlist for this model, then clear the list.
    const waitlist = await this.store.listSubscriptions(loan.modelId);
    if (waitlist.length > 0) {
      await this.events.publish({
        type: "model.available",
        correlationId,
        occurredAt: loan.returnedAt,
        modelName: loan.modelName,
        recipients: waitlist.map((s) => s.email),
      });
      await Promise.all(waitlist.map((s) => this.store.deleteSubscription(s)));
    }
    return loan;
  }

  async subscribe(user: User, modelId: string): Promise<Subscription> {
    const model = await this.store.getModel(modelId);
    if (!model) throw new AppError(404, "Device model not found");
    if (!user.email) throw new AppError(400, "Your account has no email address");

    const sub: Subscription = {
      id: `${modelId}:${user.id}`,
      modelId,
      userId: user.id,
      email: user.email,
      createdAt: this.now().toISOString(),
    };
    await this.store.upsertSubscription(sub);
    return sub;
  }

  private async loadLoan(loanId: string, next: "collected" | "returned") {
    const loan = await this.store.getLoan(loanId);
    if (!loan) throw new AppError(404, "Loan not found");
    if (!canMoveTo(loan, next)) throw new AppError(409, `Loan is ${loan.status}, cannot mark as ${next}`);
    return loan;
  }

  private async setDevice(loan: Loan, status: "onLoan" | "available") {
    const current = await this.store.getDevice(loan.deviceId, loan.modelId);
    if (!current) throw new AppError(500, "Device record missing");
    const device = { ...current.doc, status, loanId: status === "available" ? undefined : loan.id };
    const saved = await this.store.replaceDeviceIfUnchanged(device, current.etag);
    if (!saved) throw new AppError(409, "Device was changed by another request, try again");
  }
}
