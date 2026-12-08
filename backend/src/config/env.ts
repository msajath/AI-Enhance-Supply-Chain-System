import path from 'path';
import dotenv from 'dotenv';
import { z } from 'zod';

// Load .env from root project directory or current working directory
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });
dotenv.config({ path: path.resolve(__dirname, '../../../../.env') });
dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), '../../.env') });
dotenv.config(); // fallback

const envSchema = z.object({
  PORT: z.string().default('4000').transform((val) => parseInt(val, 10)),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  DB_HOST: z.string().default('localhost'),
  DB_PORT: z.string().default('5434').transform((val) => parseInt(val, 10)),
  DB_USER: z.string().default('qorvenz_user'),
  DB_PASSWORD: z.string().default('qorvenz_dev_secret_2026'),
  DB_NAME: z.string().default('qorvenz_db'),
  DB_SSL: z
    .string()
    .default('false')
    .transform((val) => val === 'true'),
  JWT_SECRET: z.string().min(32).default('qorvenz_super_secret_jwt_key_sprint1_minimum_32_characters_long'),
  JWT_EXPIRES_IN: z
    .string()
    .trim()
    .regex(/^\d+(ms|s|m|h|d|w|y)?$/i, 'JWT_EXPIRES_IN must be a valid duration (e.g. 15m, 1h, 900)')
    .default('15m'),
  JWT_ISSUER: z.string().default('qorvenz-api'),
  JWT_AUDIENCE: z.string().default('qorvenz-web'),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error('Invalid environment variables detected:', JSON.stringify(parsed.error.format(), null, 2));
  throw new Error('Environment configuration validation failed');
}

export const env = parsed.data;
export type Env = z.infer<typeof envSchema>;

// The default JWT secret is public (it is in the repository and .env.example), so anyone
// could forge tokens with it. Allow it only when NODE_ENV is explicitly set to development
// or test; an unset NODE_ENV (which defaults to development above) does not count.
const explicitNodeEnv = process.env.NODE_ENV;
const usesPublicJwtSecret = !process.env.JWT_SECRET || env.JWT_SECRET.startsWith('qorvenz_super_secret');
if (usesPublicJwtSecret && explicitNodeEnv !== 'development' && explicitNodeEnv !== 'test') {
  throw new Error('Set a unique JWT_SECRET (at least 32 characters). The default secret is only allowed when NODE_ENV is development or test.');
}

/** Browser origins allowed to call the API; the local Vite dev server is never allowed in production. */
export const allowedBrowserOrigins: readonly string[] = [
  env.CORS_ORIGIN,
  ...(env.NODE_ENV === 'production' ? [] : ['http://localhost:5173', 'http://127.0.0.1:5173']),
];
