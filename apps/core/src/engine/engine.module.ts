import { Module } from "@nestjs/common";
import { ENGINE_CLIENT } from "./engine-client.ts";
import { UnavailableEngineClient } from "./unavailable-engine.client.ts";

@Module({
  providers: [{ provide: ENGINE_CLIENT, useClass: UnavailableEngineClient }],
  exports: [ENGINE_CLIENT],
})
export class EngineModule {}
