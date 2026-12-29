"use server";

import { redirect } from "next/navigation";
import { after } from "next/server";
import { z } from "zod";
import { choice, flag, id, optionalText, text } from "@/lib/admin/fields";
import { links } from "@/lib/admin/links";
import { COMPANY_STAGES } from "@/lib/growth/types";
import { adminAction } from "@/lib/server/growth/admin/action";
import { runNow } from "@/lib/server/growth/admin/agents";
import { endHold } from "@/lib/server/growth/admin/holds";
import {
  addCompany,
  addContact,
  addSuppression,
  blockCompany,
  clearDemo,
  correctRecord,
  ERASE_PHRASE,
  eraseContact,
  importStarter,
  loadDemo,
  moveStage,
  removeSuppression,
  researchAgain,
  resumeOutreach,
  STAGE_MOVES,
  STOP_REASONS,
  stopOutreach,
  stopPerson,
} from "@/lib/server/growth/admin/pipeline";
import { prepareMessage } from "@/lib/server/growth/admin/prepare";
import { companyInput } from "@/lib/server/growth/agents/scout";

/* None of these sends or publishes, and only the last two start an agent, so all but those work with the kill switch
   on: stopping someone from being contacted must always be possible. */

const why = choice(STOP_REASONS);
const CHOOSE = { error: "Choose one of the options" };
/** An empty field of a form is a value nobody has given. */
const orNull = (max: number) => optionalText(max).transform((v) => v || null);

export const importStarterAction = adminAction("changed the pipeline", {
  input: z.object({}),
  run: () => importStarter(),
});

export const loadDemoAction = adminAction("changed the pipeline", {
  input: z.object({}),
  run: () => loadDemo(),
});

export const clearDemoAction = adminAction("changed the pipeline", {
  input: z.object({}),
  run: () => clearDemo(),
});

export const moveStageAction = adminAction("changed the pipeline", {
  input: z
    .object({
      id,
      move: choice(STAGE_MOVES),
      seen: choice(COMPANY_STAGES),
      reason: optionalText(500),
    })
    // A yes needs no words: the fit score and its reason are on record. Every other decision does.
    .refine((v) => v.move === "qualify" || v.reason, {
      path: ["reason"],
      message: "Write a reason",
    }),
  run: ({ id, move, reason, seen }) => moveStage(id, move, reason, seen),
});

export const stopContactAction = adminAction("changed who may be written to", {
  input: z.object({ id, why }),
  run: ({ id, why }) => stopPerson(id, why),
});

export const endHoldAction = adminAction("changed who may be written to", {
  // The holdKey: two dates with a space between them.
  input: z.object({ id, seen: z.string({ error: "Reload the page and try again" }).max(60) }),
  run: ({ id, seen }) => endHold(id, seen),
});

export const eraseContactAction = adminAction("erased a contact", {
  input: z.object({
    id,
    suppress: flag,
    typed: z
      .string({ error: `Type "${ERASE_PHRASE}" to confirm` })
      .refine((v) => v.trim().toLowerCase() === ERASE_PHRASE, `Type "${ERASE_PHRASE}" to confirm`),
  }),
  run: ({ id, suppress }) => eraseContact(id, suppress),
});

export const blockCompanyAction = adminAction("changed who may be written to", {
  input: z.object({ id, why }),
  run: ({ id, why }) => blockCompany(id, why),
});

export const stopOutreachAction = adminAction("changed who may be written to", {
  input: z.object({ id, reason: text(300, "a reason") }),
  run: ({ id, reason }) => stopOutreach(id, reason),
});

export const resumeOutreachAction = adminAction("changed who may be written to", {
  input: z.object({ id, seen: z.string().max(2000) }),
  run: ({ id, seen }) => resumeOutreach(id, seen),
});

export const addSuppressionAction = adminAction("changed who may be written to", {
  input: z.object({
    value: text(254, "an email address or a domain"),
    why,
    note: optionalText(300),
  }),
  run: ({ value, note, why }) => addSuppression(value, note, why),
});

export const removeSuppressionAction = adminAction("changed who may be written to", {
  input: z.object({ id }),
  run: ({ id }) => removeSuppression(id),
});

export const addCompanyAction = adminAction("changed the pipeline", {
  input: z.object({
    name: text(200, "the name of the company"),
    domain: text(254, "its website"),
    country: text(2, "the two-letter code of the country"),
    city: orNull(100),
    industry: text(100, "what it does, in a word or two"),
    size: z.enum(companyInput.shape.size.enum, CHOOSE),
    legal_form: orNull(100),
    legal_form_source: orNull(1000),
    segment: z.string({ error: "Choose a segment" }).min(1, "Choose a segment").max(80),
    summary: text(1000, "a summary"),
    signal_type: z.enum(companyInput.shape.signals.element.shape.type.enum, CHOOSE),
    signal_detail: text(500, "what happened"),
    signal_url: text(1000, "the page that reports it"),
    signal_date: optionalText(10)
      .refine((v) => !v || /^\d{4}-\d{2}(-\d{2})?$/.test(v), "Write it as 2026-04 or 2026-04-20")
      .transform((v) => v || null),
    fit_score: z.coerce
      .number({ error: "Write a number from 0 to 100" })
      .int("Write a whole number")
      .min(0, "At least 0")
      .max(100, "At most 100"),
    fit_reason: text(500, "why it has this score"),
    source_url: text(1000, "the page that says who they are"),
  }),
  run: async ({ signal_type, signal_detail, signal_url, signal_date, ...entry }) => {
    const id = await addCompany({
      ...entry,
      signals: [{ type: signal_type, detail: signal_detail, url: signal_url, date: signal_date }],
    });
    // Its own page says what may be done there and what is still missing.
    redirect(links.company(id));
  },
});

export const addContactAction = adminAction("changed the pipeline", {
  input: z.object({
    company_id: id,
    full_name: orNull(200),
    title: orNull(200),
    email: orNull(254),
    email_source_url: orNull(1000),
    linkedin_url: orNull(500),
    country: orNull(2),
  }),
  run: (entry) => addContact(entry),
});

export const correctRecordAction = adminAction("changed the pipeline", {
  input: z.object({
    id,
    country: optionalText(2),
    legalForm: optionalText(100),
    legalFormSource: optionalText(1000),
    // Not trimmed or cut: it is compared with the record as it stands.
    seen: z.string({ error: "Reload the page and try again" }),
  }),
  run: ({ id, ...record }) => correctRecord(id, record),
});

export const researchAgainAction = adminAction("started an agent", {
  input: z.object({ id }),
  run: async ({ id }) => {
    const { jobId, message } = await researchAgain(id);
    // The work takes minutes: it goes on after the answer, within the maxDuration of the company's page. When the
    // scout is busy or the budget is used up the job stays in the queue for the scheduler.
    after(() => runNow(jobId));
    return message;
  },
});

export const prepareMessageAction = adminAction("started an agent", {
  input: z.object({ id, contact: id, note: optionalText(1000) }),
  run: async ({ id, contact, note }) => {
    const { jobId, message } = await prepareMessage(id, contact, note);
    after(() => runNow(jobId));
    return message;
  },
});
