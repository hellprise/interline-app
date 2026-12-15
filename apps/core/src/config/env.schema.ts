import z from "zod";

export const EnvSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  ENGINE_URL: z.url({ protocol: /^https?$/ }).default("http://127.0.0.1:8080"),
  ENGINE_TIMEOUT_MS: z.coerce.number().int().min(1).max(4000).default(2000),
});
export type Env = z.infer<typeof EnvSchema>;
