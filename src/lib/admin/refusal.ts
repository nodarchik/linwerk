/** How long a refusal must have been on screen to count as read. */
const SEEN_MS = 3000;

/**
 * Sees to it that a refusal is never lost. It is shown inside the form, but a refusal often means that somebody else
 * settled the row, and then the refreshed page comes without that row and its form: a moment after the answer, or even
 * before it. In both cases `show` says it apart from the form.
 */
export function refusalWatch(show: (message: string) => void, seenMs = SEEN_MS) {
  let here = true;
  let unseen = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  const settle = () => {
    clearTimeout(timer);
    unseen = "";
  };
  return {
    /** The form is on the page. */
    shown() {
      here = true;
    },
    /** A new attempt: what was said before it no longer counts. */
    started: settle,
    /** `atField`: it stands under a field, where whoever corrects it or leaves has seen it. */
    refused(message: string, atField = false) {
      settle();
      if (!here) return show(message);
      if (atField) return;
      unseen = message;
      timer = setTimeout(settle, seenMs);
    },
    /** The form has left the page. */
    gone() {
      here = false;
      if (unseen) show(unseen);
      settle();
    },
  };
}
