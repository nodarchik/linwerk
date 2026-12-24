"use server";

import { adminAction } from "@/lib/server/growth/admin/action";
import * as forms from "@/lib/server/growth/admin/settings";

export const killSwitchAction = adminAction(forms.killSwitch);
export const sendingModeAction = adminAction(forms.sendingMode);
export const sendingLimitsAction = adminAction(forms.sendingLimits);
export const budgetAction = adminAction(forms.budget);

export const agentAction = adminAction(forms.agentSettings);
export const defaultModelAction = adminAction(forms.defaultModel);
export const outreachReviewAction = adminAction(forms.outreachReview);
export const senderAction = adminAction(forms.sender);

export const namedContactsAction = adminAction(forms.namedContacts);
export const regionsAction = adminAction(forms.regions);
export const limitsAction = adminAction(forms.limits);
export const segmentSwitchAction = adminAction(forms.segmentSwitch);
export const segmentAction = adminAction(forms.segment);

export const addClaimAction = adminAction(forms.addClaim);
export const editClaimAction = adminAction(forms.editClaim);
export const removeClaimAction = adminAction(forms.removeClaim);
export const confirmClaimAction = adminAction(forms.confirmClaim);
export const dismissWithdrawnAction = adminAction(forms.dismissWithdrawn);
export const acceptClaimsAction = adminAction(forms.acceptClaims);
export const offerAction = adminAction(forms.offer);
export const aboutAction = adminAction(forms.about);
export const vocabularyAction = adminAction(forms.vocabulary);
export const bookingAction = adminAction(forms.booking);

export const retentionAction = adminAction(forms.retention);
export const marketingAction = adminAction(forms.marketing);
export const pillarAction = adminAction(forms.pillar);
export const addPillarAction = adminAction(forms.addPillar);
export const removePillarAction = adminAction(forms.removePillar);
export const reportAction = adminAction(forms.report);
