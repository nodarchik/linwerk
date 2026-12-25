"use server";

import { revalidatePath } from "next/cache";
import { adminAction } from "@/lib/server/growth/admin/action";
import {
  approveSpec,
  archiveSpec,
  changeTimeSpec,
  discardIdeaSpec,
  markPostedSpec,
  promoteIdeaSpec,
  rejectSpec,
  restoreSpec,
  saveArticleSpec,
  savePostSpec,
  saveResultsSpec,
  unpublishArticle,
  unpublishInput,
} from "@/lib/server/growth/admin/content";

export const approveContentAction = adminAction("approved content", approveSpec);
export const changeTimeAction = adminAction("changed content", changeTimeSpec);
export const rejectContentAction = adminAction("changed content", rejectSpec);
export const archiveContentAction = adminAction("changed content", archiveSpec);
export const restoreContentAction = adminAction("changed content", restoreSpec);
export const saveResultsAction = adminAction("changed content", saveResultsSpec);
export const markPostedAction = adminAction("changed content", markPostedSpec);
export const saveArticleAction = adminAction("changed content", saveArticleSpec);
export const savePostAction = adminAction("changed content", savePostSpec);
export const promoteIdeaAction = adminAction("changed content", promoteIdeaSpec);
export const discardIdeaAction = adminAction("changed content", discardIdeaSpec);

export const unpublishArticleAction = adminAction("changed content", {
  input: unpublishInput,
  run: async (input) => {
    const { slug, message } = await unpublishArticle(input);
    // The same pages the publisher refreshes: without this the article stays up for up to an hour.
    if (slug) for (const path of [`/blog/${slug}`, "/blog", "/"]) revalidatePath(path);
    return message;
  },
});
