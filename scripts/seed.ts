// Loads demo device models and devices into Cosmos DB.
// Run by the pipeline after each deployment: `npm run build && npm run seed`.
// Safe to run again: it upserts by id, and leaves devices that are already
// reserved or on loan alone.
import { CosmosClient } from "@azure/cosmos";
import { DefaultAzureCredential } from "@azure/identity";
import { Device, DeviceModel } from "../src/lib/types.js";

const models: (DeviceModel & { count: number })[] = [
  { id: "dell-latitude-5440", brand: "Dell", model: "Latitude 5440", category: "Laptop", count: 4 },
  { id: "apple-macbook-air-m3", brand: "Apple", model: "MacBook Air M3", category: "Laptop", count: 3 },
  { id: "lenovo-thinkpad-e14", brand: "Lenovo", model: "ThinkPad E14", category: "Laptop", count: 2 },
  { id: "apple-ipad-10", brand: "Apple", model: "iPad (10th gen)", category: "Tablet", count: 3 },
  { id: "samsung-galaxy-tab-s9", brand: "Samsung", model: "Galaxy Tab S9", category: "Tablet", count: 2 },
  { id: "canon-eos-r50", brand: "Canon", model: "EOS R50", category: "Camera", count: 2 },
  { id: "gopro-hero-12", brand: "GoPro", model: "HERO12 Black", category: "Camera", count: 1 },
];

async function main() {
  const endpoint = process.env.COSMOS_ENDPOINT;
  if (!endpoint) throw new Error("Set COSMOS_ENDPOINT");
  const client = new CosmosClient({ endpoint, aadCredentials: new DefaultAzureCredential() });
  const db = client.database(process.env.COSMOS_DATABASE ?? "loans");
  const modelsC = db.container("deviceModels");
  const devicesC = db.container("devices");

  for (const { count, ...model } of models) {
    await modelsC.items.upsert(model);
    for (let i = 1; i <= count; i++) {
      const id = `${model.id}-${String(i).padStart(2, "0")}`;
      const { resource: existing } = await devicesC.item(id, model.id).read<Device>();
      if (existing && existing.status !== "available") continue;
      const device: Device = { id, modelId: model.id, assetTag: `TU-${id.toUpperCase()}`, status: "available" };
      await devicesC.items.upsert(device);
    }
    console.log(`seeded ${model.brand} ${model.model} (${count} devices)`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
