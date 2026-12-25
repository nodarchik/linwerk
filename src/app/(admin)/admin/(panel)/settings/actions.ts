"use server";

import { adminAction } from "@/lib/server/growth/admin/action";
import * as forms from "@/lib/server/growth/admin/settings";

export const killSwitchAction = adminAction("used the kill switch", forms.killSwitch);
export const sendingModeAction = adminAction("changed the sending mode", forms.sendingMode);
export const sendingLimitsAction = adminAction("changed the settings", forms.sendingLimits);
export const budgetAction = adminAction("changed the settings", forms.budget);

export const agentAction = adminAction("changed the settings", forms.agentSettings);
export const defaultModelAction = adminAction("changed the settings", forms.defaultModel);
export const outreachReviewAction = adminAction("changed the settings", forms.outreachReview);
export const senderAction = adminAction("changed the settings", forms.sender);

export const namedContactsAction = adminAction("changed the settings", forms.namedContacts);
export const regionsAction = adminAction("changed the settings", forms.regions);
export const limitsAction = adminAction("changed the settings", forms.limits);
export const segmentSwitchAction = adminAction("changed the settings", forms.segmentSwitch);
export const segmentAction = adminAction("changed the settings", forms.segment);

export const addClaimAction = adminAction("changed what the agents may say", forms.addClaim);
export const editClaimAction = adminAction("changed what the agents may say", forms.editClaim);
export const removeClaimAction = adminAction("changed what the agents may say", forms.removeClaim);
export const confirmClaimAction = adminAction(
  "changed what the agents may say",
  forms.confirmClaim,
);
export const dismissWithdrawnAction = adminAction(
  "changed what the agents may say",
  forms.dismissWithdrawn,
);
export const acceptClaimsAction = adminAction(
  "changed what the agents may say",
  forms.acceptClaims,
);
export const offerAction = adminAction("changed what the agents may say", forms.offer);
export const aboutAction = adminAction("changed what the agents may say", forms.about);
export const vocabularyAction = adminAction("changed what the agents may say", forms.vocabulary);
export const bookingAction = adminAction("changed the settings", forms.booking);

export const retentionAction = adminAction("changed the settings", forms.retention);
export const marketingAction = adminAction("changed the settings", forms.marketing);
export const pillarAction = adminAction("changed the settings", forms.pillar);
export const addPillarAction = adminAction("changed the settings", forms.addPillar);
export const removePillarAction = adminAction("changed the settings", forms.removePillar);
export const reportAction = adminAction("changed the settings", forms.report);
