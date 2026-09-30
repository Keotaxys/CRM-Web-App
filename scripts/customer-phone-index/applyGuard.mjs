export function assertPhoneIndexApplyGuard(args, env = process.env, plan) {
  const digest = plan?.digest?.value;
  if (plan?.summary?.blocking !== 0) {
    throw new Error('Customer phone-index apply blocked: reviewed plan contains blocking records');
  }
  const valid = args?.apply === true
    && Boolean(args.project)
    && args.project === args.confirmProject
    && typeof digest === 'string'
    && /^[a-f0-9]{64}$/u.test(digest)
    && args.confirmPlanDigest === digest
    && env.ALLOW_CUSTOMER_PHONE_INDEX === args.project;
  if (!valid) {
    throw new Error('Customer phone-index apply blocked: require --apply, matching --project/--confirm-project, exact --confirm-plan-digest, ALLOW_CUSTOMER_PHONE_INDEX and zero blocking records');
  }
  return { project: args.project, digest };
}
