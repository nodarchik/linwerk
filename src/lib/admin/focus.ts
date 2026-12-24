/**
 * Whether the focus has nowhere to be, so that `back` may take it: a button that waits, a form that is filled again and
 * a dialog that closes all drop it, and who works with the keyboard would start again at the top of the page. Whoever
 * has gone on to another field meanwhile is left there.
 */
export function focusIsLost(back: Element): boolean {
  const now = document.activeElement;
  // A dialog that is fading out still holds the focus and loses it a moment later.
  return !now || (now !== back && (now.contains(back) || !!now.closest("[data-state=closed]")));
}
