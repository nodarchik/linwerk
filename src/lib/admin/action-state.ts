/** What a server action of the panel returns, and what <ActionForm> shows. */
export interface ActionState {
  status: "idle" | "ok" | "error";
  /** Plain words for the person: what was done, or why it was not. */
  message: string;
  /** Errors by field name, shown under the field. */
  fields?: Record<string, string>;
}

export const IDLE: ActionState = { status: "idle", message: "" };

/** The shape of every action the panel's forms call: made by adminAction(). */
export type PanelAction = (previous: ActionState, form: FormData) => Promise<ActionState>;
