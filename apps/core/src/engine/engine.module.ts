import { Module } from "@nestjs/common";
import { ENGINE_CLIENT } from "./engine-client.ts";
import { HttpEngineClient } from "./http-engine.client.ts";

@Module({
  providers: [{ provide: ENGINE_CLIENT, useClass: HttpEngineClient }],
  exports: [ENGINE_CLIENT],
})
export class EngineModule {}
