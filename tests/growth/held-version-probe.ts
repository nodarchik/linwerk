/* Run as a process of its own by admin-shared.test.ts: the tests run with React's build for server components, which
   holds no state. It prints what useHeldVersion holds after each step. */

import { act, createElement } from "react";
import { useHeldVersion } from "@/components/admin/version-field";
import { IDLE, type ActionState } from "@/lib/admin/action-state";

// As much of a browser as React needs to run a component that draws nothing.
const leaving: (() => void)[] = [];
const document = {
  nodeType: 9,
  visibilityState: "visible",
  activeElement: null,
  addEventListener: (type: string, listener: () => void) => {
    if (type === "visibilitychange") leaving.push(listener);
  },
  removeEventListener: () => {},
};
const container = {
  nodeType: 1,
  nodeName: "DIV",
  tagName: "DIV",
  namespaceURI: "http://www.w3.org/1999/xhtml",
  ownerDocument: document,
  firstChild: null,
  textContent: "",
  addEventListener: () => {},
  removeEventListener: () => {},
};
Object.assign(globalThis, {
  document,
  window: { document, HTMLIFrameElement: class {} },
  IS_REACT_ACT_ENVIRONMENT: true,
});

async function main() {
  const { createRoot } = await import("react-dom/client");
  let held = "";
  function Probe({ value, state }: { value: string; state: ActionState }) {
    held = useHeldVersion(value, state);
    return null;
  }
  const root = createRoot(container as unknown as Element);
  const seen: string[] = [];
  const show = async (value: string, state: ActionState) => {
    await act(async () => root.render(createElement(Probe, { value, state })));
    seen.push(held);
  };
  const leave = async () => {
    document.visibilityState = "hidden";
    await act(async () => leaving.forEach((listener) => listener()));
    document.visibilityState = "visible";
  };
  const words = (): ActionState => ({ status: "error", message: "A claim is not approved" });

  await show("4", IDLE);
  await show("5", IDLE);
  await show("5", { status: "error", message: "Version 5 came into force" });
  await show("6", { status: "ok", message: "Saved" });
  const refused = words();
  await show("6", refused);
  await leave();
  await show("7", refused);
  await act(async () => root.unmount());
  process.stdout.write(JSON.stringify(seen));
}

void main();
