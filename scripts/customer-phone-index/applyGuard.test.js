import { describe, expect, it } from 'vitest';

import { assertPhoneIndexApplyGuard } from './applyGuard.mjs';

const PROJECT = 'crm-web-app-97b91';
const DIGEST = 'a'.repeat(64);
const PLAN = { summary: { blocking: 0 }, digest: { algorithm: 'SHA-256', value: DIGEST } };

describe('customer phone-index apply guard', () => {
  it('accepts only every matching production confirmation', () => {
    expect(assertPhoneIndexApplyGuard({
      apply: true,
      project: PROJECT,
      confirmProject: PROJECT,
      confirmPlanDigest: DIGEST,
    }, { ALLOW_CUSTOMER_PHONE_INDEX: PROJECT }, PLAN)).toEqual({
      project: PROJECT, digest: DIGEST,
    });
  });

  it('fails closed for a missing or mismatched guard and for blockers', () => {
    const valid = {
      apply: true, project: PROJECT, confirmProject: PROJECT, confirmPlanDigest: DIGEST,
    };
    for (const invalid of [
      { ...valid, apply: false },
      { ...valid, project: '' },
      { ...valid, confirmProject: 'wrong-project' },
      { ...valid, confirmPlanDigest: 'b'.repeat(64) },
    ]) {
      expect(() => assertPhoneIndexApplyGuard(
        invalid, { ALLOW_CUSTOMER_PHONE_INDEX: PROJECT }, PLAN,
      )).toThrow(/apply blocked/i);
    }
    expect(() => assertPhoneIndexApplyGuard(valid, {}, PLAN)).toThrow(/apply blocked/i);
    expect(() => assertPhoneIndexApplyGuard(valid, { ALLOW_CUSTOMER_PHONE_INDEX: PROJECT }, {
      ...PLAN, summary: { blocking: 1 },
    })).toThrow(/blocking/i);
  });
});
