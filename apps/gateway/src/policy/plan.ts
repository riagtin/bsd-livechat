// SPDX-License-Identifier: AGPL-3.0-only

export type PlanTier = 'community' | 'starter' | 'pro' | 'enterprise';

export interface PlanLimits {
  tier: PlanTier;
  maxChannels: number;
  maxAgentsPerChannel: number;
  monthlyBundleCredits: number;
  allowWatermarkRemoval: boolean;
  maxAllowedDomains: number;
  allowTopup: boolean;
  chatHistoryDays: number;
  hourlySessionCap: number;
  aiEnabled: boolean;
  aiMonthlyRepliesQuota: number;
  aiTrialRepliesQuota: number;
  aiAllowByoKey: boolean;
  aiMaxStructuredItems: number;
  aiMaxDocuments: number;
  aiMaxUrls: number;
  aiMaxTurnsPerSession: number;
}

export interface IPlanPolicy {
  getLimits(tier: PlanTier, overrides?: Partial<PlanLimits>): PlanLimits;
  canRemoveWatermark(tier: PlanTier): boolean;
  isDomainAllowed(tier: PlanTier, currentDomainsCount: number): boolean;
  canUseAi(tier: PlanTier, subscriptionStatus?: string, overrides?: Partial<PlanLimits>): boolean;
}

const DEFAULT_PLAN_LIMITS: Record<PlanTier, PlanLimits> = {
  community: {
    tier: 'community',
    maxChannels: 1,
    maxAgentsPerChannel: 1,
    monthlyBundleCredits: 0, // Self-hosted (direct WABA, no platform credits)
    allowWatermarkRemoval: false, // NOTICE §7(b) mandatory attribution
    maxAllowedDomains: 10,
    allowTopup: false,
    chatHistoryDays: 30,
    hourlySessionCap: 50,
    aiEnabled: false,
    aiMonthlyRepliesQuota: 0,
    aiTrialRepliesQuota: 0,
    aiAllowByoKey: false,
    aiMaxStructuredItems: 0,
    aiMaxDocuments: 0,
    aiMaxUrls: 0,
    aiMaxTurnsPerSession: 0,
  },
  starter: {
    tier: 'starter',
    maxChannels: 1,
    maxAgentsPerChannel: 2,
    monthlyBundleCredits: 200,
    allowWatermarkRemoval: false, // Watermark mandatory
    maxAllowedDomains: 1, // Exactly 1 domain
    allowTopup: true,
    chatHistoryDays: 30,
    hourlySessionCap: 50,
    aiEnabled: true,
    aiMonthlyRepliesQuota: 500,
    aiTrialRepliesQuota: 50,
    aiAllowByoKey: false,
    aiMaxStructuredItems: 30,
    aiMaxDocuments: 3,
    aiMaxUrls: 3,
    aiMaxTurnsPerSession: 8,
  },
  pro: {
    tier: 'pro',
    maxChannels: 5,
    maxAgentsPerChannel: 10,
    monthlyBundleCredits: 0, // BYO-WABA (billed directly by Meta)
    allowWatermarkRemoval: true,
    maxAllowedDomains: 10,
    allowTopup: false,
    chatHistoryDays: 90,
    hourlySessionCap: 200,
    aiEnabled: true,
    aiMonthlyRepliesQuota: 2500,
    aiTrialRepliesQuota: 0,
    aiAllowByoKey: true,
    aiMaxStructuredItems: 150,
    aiMaxDocuments: 15,
    aiMaxUrls: 15,
    aiMaxTurnsPerSession: 12,
  },
  enterprise: {
    tier: 'enterprise',
    maxChannels: 999,
    maxAgentsPerChannel: 999,
    monthlyBundleCredits: 10000,
    allowWatermarkRemoval: true,
    maxAllowedDomains: 999,
    allowTopup: true,
    chatHistoryDays: 365,
    hourlySessionCap: 1000,
    aiEnabled: true,
    aiMonthlyRepliesQuota: 25000,
    aiTrialRepliesQuota: 0,
    aiAllowByoKey: true,
    aiMaxStructuredItems: 1000,
    aiMaxDocuments: 100,
    aiMaxUrls: 100,
    aiMaxTurnsPerSession: 20,
  },
};

export class PlanCatalogPolicy implements IPlanPolicy {
  getLimits(tier: PlanTier, overrides?: Partial<PlanLimits>): PlanLimits {
    const base = DEFAULT_PLAN_LIMITS[tier] || DEFAULT_PLAN_LIMITS.starter;
    if (tier === 'enterprise' && overrides) {
      return { ...base, ...overrides };
    }
    return base;
  }

  canRemoveWatermark(tier: PlanTier): boolean {
    return this.getLimits(tier).allowWatermarkRemoval;
  }

  isDomainAllowed(tier: PlanTier, currentDomainsCount: number): boolean {
    const limits = this.getLimits(tier);
    return currentDomainsCount < limits.maxAllowedDomains;
  }

  canUseAi(tier: PlanTier, subscriptionStatus?: string, overrides?: Partial<PlanLimits>): boolean {
    const limits = this.getLimits(tier, overrides);
    if (!limits.aiEnabled) {
      return false;
    }
    if (!subscriptionStatus) {
      return true;
    }
    return subscriptionStatus === 'active' || subscriptionStatus === 'trialing' || subscriptionStatus === 'grace';
  }
}

export const planPolicy = new PlanCatalogPolicy();

