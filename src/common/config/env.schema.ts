import { z } from 'zod';

const envSchema = z
  .object({
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    NODE_ENV: z
      .enum(['development', 'production', 'test'])
      .default('development'),
    DATABASE_URL: z
      .string()
      .url()
      .refine(
        (value) =>
          value.startsWith('postgresql://') ||
          value.startsWith('postgres://'),
        'DATABASE_URL must use the PostgreSQL protocol',
      ),
    ADMIN_API_KEY: z.string().min(1),
    PROVIDER_API_MODE: z.enum(['stub', 'live']).default('stub'),
    PROVIDER_WEBHOOK_SECRET: z.string().min(1),
    SHOPEE_WEBHOOK_SECRET: z.string().min(1),
    LAZADA_WEBHOOK_SECRET: z.string().min(1),
    DEFAULT_USD_TO_MYR: z.coerce.number().positive(),
    DEFAULT_MARKUP: z.coerce.number().positive(),
  })
  .passthrough();

export function validateEnv(config: Record<string, unknown>) {
  return envSchema.parse(config);
}
