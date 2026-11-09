import { ApiKeyError } from './types.js';

const MIN_KEY_LENGTH = 16;
const MAX_KEY_LENGTH = 512;

/**
 * myITprocess does not document a key format, so this only checks what keeps
 * the key safe to put in a header: 16-512 visible ASCII characters (no
 * whitespace or control characters, so it can never inject header lines).
 * No error message here ever includes the key.
 */
export function validateApiKey(raw: string): string {
  const key = raw.trim();
  if (!key) throw new ApiKeyError('No myITprocess API key was provided.');
  if (key.length < MIN_KEY_LENGTH || key.length > MAX_KEY_LENGTH || !/^[\x21-\x7e]+$/.test(key)) {
    throw new ApiKeyError(
      `The myITprocess API key is malformed: expected ${MIN_KEY_LENGTH}-${MAX_KEY_LENGTH} visible ASCII characters with no spaces. Create one under My Account > Account Settings > API Keys.`,
    );
  }
  return key;
}
