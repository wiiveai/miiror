import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { countBody, saltedHash, validSalt } from '../src/rarity/count';
import { countLines, failLine, optInCopy } from '../src/rarity/optin';

const SALT = '00112233445566778899aabbccddeeff';
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

describe('the opt-in rarity count', () => {
  it('hashes salt:ID with SHA-256, as the contract says', async () => {
    const hash = await saltedHash(SALT, '4C72·235A·1172');
    expect(hash).toBe(sha(`${SALT}:4C72235A1172`));
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(await saltedHash(SALT, '4C72·235A·1173')).not.toBe(hash);
    expect(await saltedHash('ffeeddccbbaa99887766554433221100', '4C72·235A·1172')).not.toBe(hash);
  });
  it('sends the salt and the hash and nothing else', async () => {
    const body = JSON.parse(countBody(SALT, await saltedHash(SALT, '4C72·235A·1172')));
    expect(Object.keys(body).sort()).toEqual(['hash', 'salt']);
    // The ID itself is not in the body.
    expect(JSON.stringify(body)).not.toMatch(/4C72|235A|1172/i);
  });
  it('refuses a salt that is not the edge\'s shape', () => {
    expect(validSalt(SALT)).toBe(true);
    for (const bad of ['', 'abc', SALT.toUpperCase(), `${SALT}0`, null, 7]) expect(validSalt(bad)).toBe(false);
  });
  it('says, next to the button, what is sent and how long the server keeps it', () => {
    const copy = optInCopy(30);
    expect(copy).toContain('The server keeps a salted count for up to 30 days, then deletes it.');
    expect(copy).toContain('a SHA-256 hash of your device ID mixed with a salt');
    expect(copy).toContain('Nothing is sent unless you press.');
    expect(optInCopy(1)).toContain('for up to 1 day,');
  });
  it('words the answer as a count of presses, not of people', () => {
    expect(countLines({ same: 1, total: 1204 }).head).toBe("Nobody else has sent this ID. It's 1 of 1,204 counted.");
    expect(countLines({ same: 3, total: 1204 }).head).toBe('This ID was sent 3 times, out of 1,204 counted.');
    expect(countLines({ same: 3, total: 1204 }).fine).toContain('any you made before');
    expect(failLine('stale')).toContain('nothing was counted');
    expect(failLine('failed')).toContain('Nothing was counted.');
  });
});
