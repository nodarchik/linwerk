import {
  ClipboardList,
  GraduationCap,
  Inbox,
  PenLine,
  Send,
  Settings2,
  Telescope,
  UserRound,
  type LucideIcon,
} from "lucide-react";
import { AGENT_LABELS } from "@/lib/growth/settings";
import type { AgentId } from "@/lib/growth/types";
import { cn } from "@/lib/utils";

export const AGENT_ICONS: Record<AgentId, LucideIcon> = {
  scout: Telescope,
  outreach: Send,
  inbox: Inbox,
  marketing: PenLine,
  coach: GraduationCap,
  chief: ClipboardList,
};

/** What an agent id is called. "all", "system" and null (a person) are possible in the data too. */
export function agentName(agent: string | null): string {
  if (agent === null) return "A person";
  if (agent === "all") return "All agents";
  if (agent === "system") return "System";
  return AGENT_LABELS[agent as AgentId]?.name ?? agent;
}

/** An agent's icon and name. `iconOnly` keeps the name for screen readers and the tooltip. */
export function AgentBadge({
  agent,
  iconOnly = false,
  className,
}: {
  agent: string | null;
  iconOnly?: boolean;
  className?: string;
}) {
  const Icon = agent === null ? UserRound : (AGENT_ICONS[agent as AgentId] ?? Settings2);
  const name = agentName(agent);
  return (
    <span
      className={cn("inline-flex items-center gap-2 text-sm font-medium", className)}
      title={iconOnly ? name : undefined}
    >
      <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-accent text-accent-foreground">
        <Icon className="size-3.5" aria-hidden />
      </span>
      <span className={iconOnly ? "sr-only" : undefined}>{name}</span>
    </span>
  );
}
