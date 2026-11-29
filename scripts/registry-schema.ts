/** Loads registry/registry.schema.json and validates a registry object against it. Shared by the sync and the validator. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';

export const REGISTRY_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'registry');

export function loadRegistrySchema(): object {
  return JSON.parse(fs.readFileSync(path.join(REGISTRY_DIR, 'registry.schema.json'), 'utf8')) as object;
}

/** Human-readable problems; empty when the registry conforms. */
export function validateRegistry(schema: object, registry: unknown): string[] {
  const Ajv = Ajv2020 as unknown as typeof Ajv2020.default;
  const validate = new Ajv({ allErrors: true, strict: true, strictRequired: false, strictTypes: false }).compile(schema);
  if (validate(registry)) return [];
  return (validate.errors ?? []).map((error) => `${error.instancePath || '/'} ${error.message ?? 'invalid'}`);
}
