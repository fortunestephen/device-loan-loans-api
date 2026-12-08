import { EventPublisher, LogOnlyPublisher, ServiceBusPublisher } from "../events/publisher.js";
import { CosmosStore } from "../store/cosmosStore.js";
import { LoanStore } from "../store/store.js";
import { config } from "./config.js";
import { LoanService } from "./loanService.js";

// Created once per Function App instance and reused between requests.
let store: LoanStore | undefined;
let service: LoanService | undefined;

export function getStore(): LoanStore {
  store ??= new CosmosStore();
  return store;
}

export function getService(): LoanService {
  if (!service) {
    // Until the queue exists, events are only logged (see development plan).
    const events: EventPublisher = config.serviceBusNamespace() ? new ServiceBusPublisher() : new LogOnlyPublisher();
    service = new LoanService(getStore(), events, config.loanDays());
  }
  return service;
}
