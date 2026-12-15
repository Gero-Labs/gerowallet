// @vitest-environment node
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
// The test config resolves node:crypto to a browser polyfill; these scripts run on Node.
vi.mock('node:crypto', async () => (await import('node:module')).createRequire(import.meta.url)('node:crypto'));
import { BUILD_INPUTS_FORMAT, buildInputs, readBuildInputs, secretMatches, serializeBuildInputs } from './release-inputs.mjs';
import { SECRETS, VARIABLES, productionEnv } from './write-production-env.mjs';

const COMMIT = 'a'.repeat(40);
const ENV = { VITE_BACKEND_URL: 'https://backend.example', VITE_SYNC_WS_URL: 'wss://sync.example', GOOGLE_CLIENT_ID: 'id.apps.googleusercontent.com', VITE_IS_BETA: 'false' };

describe('buildInputs', () => {
  it('records every variable as written, and each secret only as its SHA-256', () => {
    const inputs = buildInputs({ envText: productionEnv({ ...ENV, VITE_MOONPAY_API_KEY: 'pk_live_abc' }), commit: COMMIT });
    expect(inputs.format).toBe(BUILD_INPUTS_FORMAT);
    expect(inputs.sourceCommit).toBe(COMMIT);
    expect(Object.keys(inputs.env)).toEqual(VARIABLES);
    expect(inputs.env.VITE_BACKEND_URL).toBe('https://backend.example');
    expect(inputs.env.VITE_KAISEREX_OAUTH_URL).toBe('');
    expect(Object.keys(inputs.secrets)).toEqual(SECRETS);
    expect(inputs.secrets.VITE_MOONPAY_API_KEY).toBe(createHash('sha256').update('pk_live_abc').digest('hex'));
    expect(serializeBuildInputs(inputs)).not.toContain('pk_live_abc');
  });

  it('records an empty secret as null', () => {
    expect(buildInputs({ envText: productionEnv(ENV), commit: COMMIT }).secrets.VITE_MOONPAY_API_KEY).toBeNull();
  });

  it.each(['false', 'true'])('reproduces the release with the ownership guide set to %s', guide => {
    const envText = productionEnv({ ...ENV, VITE_MOONPAY_API_KEY: 'pk_live_abc', VITE_OWNERSHIP_GUIDE_PUBLISHED: guide });
    const inputs = readBuildInputs(serializeBuildInputs(buildInputs({ envText, commit: COMMIT })));
    expect(productionEnv({ ...inputs.env, VITE_MOONPAY_API_KEY: 'pk_live_abc' })).toBe(envText);
  });

  it('refuses a short commit or an env file that lacks a name', () => {
    expect(() => buildInputs({ envText: productionEnv(ENV), commit: 'abc123' })).toThrow('full 40-character');
    expect(() => buildInputs({ envText: 'VITE_BACKEND_URL=x\n', commit: COMMIT })).toThrow('missing from the env file');
  });
});

describe('readBuildInputs / secretMatches', () => {
  it('refuses another format or a record without its fields', () => {
    expect(() => readBuildInputs('{"format":"other"}')).toThrow(BUILD_INPUTS_FORMAT);
    const inputs = buildInputs({ envText: productionEnv(ENV), commit: COMMIT });
    delete inputs.env.VITE_IS_BETA;
    expect(() => readBuildInputs(JSON.stringify(inputs))).toThrow('lacks VITE_IS_BETA');
  });

  it('lets a newer clone read an older record, checking only its shape', () => {
    const older = buildInputs({ envText: productionEnv(ENV), commit: COMMIT });
    delete older.env.VITE_CIP45_DEFAULT_ENABLED; // a variable the release did not have yet
    older.env.VITE_RETIRED = 'x'; // and one since removed
    expect(() => readBuildInputs(JSON.stringify(older))).toThrow('lacks VITE_CIP45_DEFAULT_ENABLED');
    expect(readBuildInputs(JSON.stringify(older), { strict: false }).env.VITE_RETIRED).toBe('x');
    expect(() => readBuildInputs(JSON.stringify({ ...older, env: { 'bad name': '' } }), { strict: false })).toThrow('invalid variable');
    expect(() => readBuildInputs(JSON.stringify({ ...older, secrets: { VITE_X: 'nothex' } }), { strict: false })).toThrow('invalid hash');
  });

  it('matches a secret only to its own hash, and a null hash only to an empty value', () => {
    const hash = createHash('sha256').update('pk_live_abc').digest('hex');
    expect(secretMatches(hash, 'pk_live_abc')).toBe(true);
    expect(secretMatches(hash, 'pk_live_abd')).toBe(false);
    expect(secretMatches(hash, '')).toBe(false);
    expect(secretMatches(null, '')).toBe(true);
    expect(secretMatches(null, 'pk_live_abc')).toBe(false);
  });
});
