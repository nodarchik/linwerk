import { useCallback, useEffect, useRef } from "react";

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

/**
 * Puts the focus at the start of the page's content when nothing holds it any more. It waits a moment, because a dialog
 * that closes gives the focus back a moment later too, and that comes first.
 */
export function rescueFocus() {
  setTimeout(() => {
    const now = document.activeElement;
    if (!now || now === document.body)
      document.getElementById("main-content")?.focus({ preventScroll: true });
  });
}

/**
 * For what often leaves the page once its action went through: a button whose place another one takes, a row that is
 * settled. Call the function it returns when the action has answered.
 */
export function useFocusRescue(): () => void {
  const answered = useRef(false);
  useEffect(
    () => () => {
      if (answered.current) rescueFocus();
    },
    [],
  );
  return useCallback(() => {
    answered.current = true;
  }, []);
}
