import { describe, expect, it } from 'vitest';
import { applyEnv, envValue, parseEnv } from '../src/envfile.ts';

const text = ['# the language model', 'LLM_KEY=abc', '', '# Discord', '# the bot', 'DISCORD_TOKEN="x y"', 'OLD=1 # gone soon', ''].join('\n');

describe('the .env editor', () => {
  it('reads keys, values and the comments above them', () => {
    expect(parseEnv(text)).toEqual([
      { key: 'LLM_KEY', value: 'abc', note: 'the language model' },
      { key: 'DISCORD_TOKEN', value: 'x y', note: 'Discord\nthe bot' },
      { key: 'OLD', value: '1', note: '' },
    ]);
  });
  it('writes back only what changed, removes what was left out, adds new keys at the end', () => {
    const out = applyEnv(text, [
      { key: 'LLM_KEY', value: 'abc' },
      { key: 'DISCORD_TOKEN', value: "it's" },
      { key: 'NEW_ONE', value: 'v' },
    ]);
    expect(out).toBe(['# the language model', 'LLM_KEY=abc', '', '# Discord', '# the bot', 'DISCORD_TOKEN="it\'s"', 'NEW_ONE=v', ''].join('\n'));
    expect(parseEnv(out).map((e) => e.value)).toEqual(['abc', "it's", 'v']);
  });
  it('refuses what a .env cannot hold', () => {
    expect(envValue('a\nb')).toBeNull();
    expect(envValue(`'"\``)).toBeNull();
    expect(() => applyEnv('', [{ key: '1X', value: 'v' }])).toThrow(/not a key/);
  });
});
