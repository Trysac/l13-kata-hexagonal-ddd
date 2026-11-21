import { MemoryStore } from "#adapters/memory/memory-store.ts";
import { portContract } from "../../../packages/application/test/contracts/unit-of-work.contract.ts";

portContract("memory", async () => new MemoryStore());
