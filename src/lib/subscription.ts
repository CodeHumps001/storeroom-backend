import prisma from "./prisma";

export async function getPlanConfig() {
  const config = await prisma.platformConfig.findUnique({ where: { id: "global" } });
  return config ?? {
    proMonthlyPrice: 100,
    freeProductLimit: 50,
    freeBranchLimit: 1,
    freeStaffLimit: 1,
    proBranchLimit: null,
    proStaffLimit: 5,
    trialLengthDays: 14,
  };
}

export function hasProAccess(organization: {
  plan: string;
  subscriptionStatus: string;
  subscriptionExpiry: Date | null;
  currentPeriodEnd: Date | null;
  trialEnd: Date | null;
}) {
  const now = new Date();
  const trialActive = !!organization.trialEnd && organization.trialEnd > now;
  const paidPeriodEnd = organization.currentPeriodEnd ?? organization.subscriptionExpiry;
  const paidPlanActive =
    organization.plan === "PRO" &&
    organization.subscriptionStatus === "ACTIVE" &&
    !!paidPeriodEnd &&
    paidPeriodEnd > now;
  return trialActive || paidPlanActive;
}

export async function getOrganizationEntitlements(organizationId: string) {
  const [organization, config] = await Promise.all([
    prisma.organization.findUnique({
      where: { id: organizationId },
      select: {
        plan: true,
        subscriptionStatus: true,
        subscriptionExpiry: true,
        currentPeriodEnd: true,
        trialEnd: true,
        isSuspended: true,
      },
    }),
    getPlanConfig(),
  ]);
  if (!organization) throw new Error("Organization not found");

  const pro = hasProAccess(organization);
  return {
    pro,
    config,
    productLimit: pro ? null : config.freeProductLimit,
    branchLimit: pro ? config.proBranchLimit : config.freeBranchLimit,
    staffLimit: pro ? config.proStaffLimit : config.freeStaffLimit,
    suspended: organization.isSuspended,
  };
}
