"use server";

import { revalidatePath } from "next/cache";
import { adminAction } from "@/lib/server/growth/admin/action";
import {
  approveSpec,
  archiveSpec,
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

export const approveContentAction = adminAction(approveSpec);
export const rejectContentAction = adminAction(rejectSpec);
export const archiveContentAction = adminAction(archiveSpec);
export const restoreContentAction = adminAction(restoreSpec);
export const saveResultsAction = adminAction(saveResultsSpec);
export const markPostedAction = adminAction(markPostedSpec);
export const saveArticleAction = adminAction(saveArticleSpec);
export const savePostAction = adminAction(savePostSpec);
export const promoteIdeaAction = adminAction(promoteIdeaSpec);
export const discardIdeaAction = adminAction(discardIdeaSpec);

export const unpublishArticleAction = adminAction({
  input: unpublishInput,
  run: async (input) => {
    const { slug, message } = await unpublishArticle(input);
    // The same pages the publisher refreshes: without this the article stays up for up to an hour.
    if (slug) for (const path of [`/blog/${slug}`, "/blog", "/"]) revalidatePath(path);
    return message;
  },
});
