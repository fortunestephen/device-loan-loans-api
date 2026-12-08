import { ServiceBusClient, ServiceBusSender } from "@azure/service-bus";
import { DefaultAzureCredential } from "@azure/identity";
import { config } from "../lib/config.js";
import { log } from "../lib/log.js";

export type LoanEventType = "loan.collected" | "loan.returned" | "model.available";

/** The message contract shared with the Notification Service. */
export interface LoanEvent {
  type: LoanEventType;
  correlationId: string;
  occurredAt: string;
  modelName: string;
  /** Who should get an email about this event. */
  recipients: string[];
  loan?: { id: string; assetTag: string; dueAt: string; collectedAt?: string; returnedAt?: string };
}

export interface EventPublisher {
  publish(event: LoanEvent): Promise<void>;
}

/**
 * Stand-in used before the queue exists (and in tests): it only writes the
 * event to the log. Listed as a fake in the development plan.
 */
export class LogOnlyPublisher implements EventPublisher {
  published: LoanEvent[] = [];
  async publish(event: LoanEvent) {
    this.published.push(event);
    log.info("event.published.fake", { type: event.type, correlationId: event.correlationId });
  }
}

/** Sends events to the Service Bus queue, signing in with the Function App's managed identity. */
export class ServiceBusPublisher implements EventPublisher {
  private sender: ServiceBusSender;

  constructor() {
    const client = new ServiceBusClient(`${config.serviceBusNamespace()}.servicebus.windows.net`, new DefaultAzureCredential());
    this.sender = client.createSender(config.serviceBusQueue());
  }

  async publish(event: LoanEvent) {
    await this.sender.sendMessages({
      body: event,
      contentType: "application/json",
      correlationId: event.correlationId,
      subject: event.type,
    });
    log.info("event.published", { type: event.type, correlationId: event.correlationId });
  }
}
