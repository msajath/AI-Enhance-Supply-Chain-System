import { describe, expect, it } from 'vitest';
import { types } from 'pg';
import '../src/config/database';

describe('PostgreSQL DATE parsing', () => {
  it('returns calendar dates unchanged instead of a timezone-shifted Date', () => {
    expect(types.getTypeParser(types.builtins.DATE)('2027-03-15')).toBe('2027-03-15');
  });
});
