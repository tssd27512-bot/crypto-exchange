import { describe, expect, it } from 'vitest';
import { canSupportWrite, SUPPORT_WRITE_ROLES } from '../operatorLogic';

/**
 * The frontend mirror of the server-side permission matrix row for
 * `support.write` (20261005100160): superadmin/compliance/support allowed,
 * readonly denied. This gates only the reply box; `assert_operator` in the
 * database is the authority and the SQL suite proves it independently.
 */
describe('support.write roles (frontend mirror)', () => {
  it('allows exactly superadmin, compliance and support', () => {
    expect([...SUPPORT_WRITE_ROLES]).toEqual(['superadmin', 'compliance', 'support']);
    for (const role of SUPPORT_WRITE_ROLES) {
      expect(canSupportWrite(role)).toBe(true);
    }
  });

  it('denies readonly and unknown roles', () => {
    expect(canSupportWrite('readonly')).toBe(false);
    expect(canSupportWrite('customer')).toBe(false);
    expect(canSupportWrite('')).toBe(false);
  });

  it('denies a missing role', () => {
    expect(canSupportWrite(null)).toBe(false);
  });
});
