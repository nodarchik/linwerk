"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { choice, id, optionalText, text } from "@/lib/admin/fields";
import { links } from "@/lib/admin/links";
import { AGENT_IDS } from "@/lib/growth/types";
import { adminAction } from "@/lib/server/growth/admin/action";
import {
  acceptLesson,
  activateVersion,
  answerConclusion,
  answerExperiment,
  answerRetire,
  concludeByHand,
  MAX_LESSON_CHARS,
  MAX_PLAYBOOK_CHARS,
  rejectLesson,
  rejectVersion,
  restoreLesson,
  retireLesson,
  rewordLesson,
  saveByHand,
} from "@/lib/server/growth/admin/learning";

/** The two answers to a proposal of the coach's. */
const answer = choice(["accept", "reject"]).transform((v) => v === "accept");

export const acceptLessonAction = adminAction("decided on what the agents learned", {
  input: z.object({ id }),
  run: ({ id }) => acceptLesson(id),
});

export const rewordLessonAction = adminAction("decided on what the agents learned", {
  input: z.object({ id, lesson: text(MAX_LESSON_CHARS, "the lesson") }),
  run: ({ id, lesson }) => rewordLesson(id, lesson),
});

export const rejectLessonAction = adminAction("decided on what the agents learned", {
  input: z.object({ id }),
  run: ({ id }) => rejectLesson(id),
});

export const retireLessonAction = adminAction("decided on what the agents learned", {
  input: z.object({ id }),
  run: ({ id }) => retireLesson(id),
});

export const restoreLessonAction = adminAction("decided on what the agents learned", {
  input: z.object({ id }),
  run: ({ id }) => restoreLesson(id),
});

export const answerRetireAction = adminAction("decided on what the agents learned", {
  input: z.object({ id, answer }),
  run: ({ id, answer }) => answerRetire(id, answer),
});

export const activatePlaybookAction = adminAction("decided on what the agents learned", {
  input: z.object({ id }),
  run: ({ id }) => activateVersion(id),
});

export const rejectPlaybookAction = adminAction("decided on what the agents learned", {
  input: z.object({ id }),
  run: ({ id }) => rejectVersion(id),
});

export const savePlaybookAction = adminAction("decided on what the agents learned", {
  input: z.object({
    agent: choice(AGENT_IDS),
    base: z.coerce.number().int().min(0),
    body: text(MAX_PLAYBOOK_CHARS, "the playbook"),
    note: optionalText(300),
  }),
  run: async (input) => {
    const version = await saveByHand(input);
    // Out of the editor, to the version that is now in force.
    redirect(`${links.learningView("playbooks")}&agent=${input.agent}&saved=${version}`);
  },
});

export const concludeExperimentAction = adminAction("decided on what the agents learned", {
  input: z.object({ id, result: text(1000, "what it showed") }),
  run: ({ id, result }) => concludeByHand(id, result),
});

export const answerExperimentAction = adminAction("decided on what the agents learned", {
  input: z.object({ id, answer }),
  run: ({ id, answer }) => answerExperiment(id, answer),
});

export const answerConclusionAction = adminAction("decided on what the agents learned", {
  input: z.object({ id, answer }),
  run: ({ id, answer }) => answerConclusion(id, answer),
});
