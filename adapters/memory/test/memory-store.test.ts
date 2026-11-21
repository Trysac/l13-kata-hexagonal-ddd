import { MemoryStore } from "#adapters/memory/memory-store.ts";
import { portContract } from "../../../packages/application/test/contracts/unit-of-work.contract.ts";

/** The whole private state of the store (Maps and Sets as arrays). */
const dump = async (store: unknown) =>
  JSON.stringify(Reflect.get(store as object, "t"), (_, v: unknown) =>
    v instanceof Map || v instanceof Set ? [...v] : v,
  );

portContract("memory", async () => new MemoryStore(), dump);
