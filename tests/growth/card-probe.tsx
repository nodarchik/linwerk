/* Run as a process of its own, as admin-texts-probe.ts is, for parts of the panel that are bound to the server or hold
   a question. It reads the name of the part and its props, and prints the part as a browser gets it. A question that
   opens after a click is printed behind its button, with its fields. */

import { resolve } from "node:path";
import { createElement, type ComponentType, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

/** Puts something in the place of a module before anything asks for it. */
function instead(file: string, exports: object) {
  const id = require.resolve(file);
  require.cache[id] = { id, filename: id, loaded: true, exports } as NodeJS.Module;
}
const inPanel = (path: string) => resolve("src", path);
const noAction = new Proxy({}, { get: (_, name) => (name === "__esModule" ? true : () => {}) });

instead("server-only", {});
for (const page of ["outreach", "inbox", "pipeline"])
  instead(inPanel(`app/(admin)/admin/(panel)/${page}/actions.ts`), noAction);
instead(inPanel("components/admin/confirm-action.tsx"), {
  ConfirmAction: (p: {
    trigger: ReactNode;
    confirm: { title: ReactNode; description: ReactNode };
    children?: ReactNode;
  }) => (
    <>
      <button>{p.trigger}</button>
      <div role="alertdialog">
        {p.confirm.title} {p.confirm.description}
        {p.children}
      </div>
    </>
  ),
});

const PARTS: Record<string, string> = {
  AskAgain: "components/admin/outreach/ask-again.tsx",
  DraftCard: "components/admin/outreach/draft-card.tsx",
  EmailRow: "components/admin/outreach/email-row.tsx",
  PreparePanel: "components/admin/pipeline/prepare.tsx",
  ResearchCompany: "components/admin/outreach/research-company.tsx",
  ResearchPanel: "components/admin/pipeline/record.tsx",
  TodoCard: "components/admin/inbox/todo-card.tsx",
};
const [name, given] = process.argv.slice(2);
const props = JSON.parse(given, (_, value) =>
  typeof value === "string" && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(value) ? new Date(value) : value,
);
// eslint-disable-next-line @typescript-eslint/no-require-imports -- only after the modules above are in place
const Part = require(inPanel(PARTS[name]))[name] as ComponentType;
process.stdout.write(renderToStaticMarkup(createElement(Part, props)));
