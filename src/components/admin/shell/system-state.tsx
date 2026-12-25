import type { PanelState } from "@/lib/server/growth/admin/shell";
import { links } from "@/lib/admin/links";
import Link from "next/link";
import { Banner } from "../banner";
import { StatusBadge, ToneBadge } from "../status-badge";
import { TextLink } from "../text-link";
import { ReloadButton } from "./reload";

/** The state of the system in the header, on every page and at every scroll position. */
export function StateBadges({ state }: { state: PanelState }) {
  if (state.database !== "ok") return <ToneBadge tone="danger">No database</ToneBadge>;
  // Neither the kill switch nor the sending mode is known then, so nothing is said about them.
  if (state.growth !== "ok") return <ToneBadge tone="danger">Growth system down</ToneBadge>;
  return (
    <Link
      href={links.settings}
      className="flex shrink-0 items-center gap-1.5 rounded-md outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
    >
      {state.demo && (
        <ToneBadge tone="warning">
          Demo<span className="max-sm:sr-only"> data</span>
        </ToneBadge>
      )}
      {state.killSwitch ? (
        <ToneBadge tone="danger">All stopped</ToneBadge>
      ) : (
        <StatusBadge kind="sending" value={state.sendingMode} />
      )}
      <span className="sr-only">Open settings</span>
    </Link>
  );
}

/** What keeps the system from working, in a sentence, above the page. */
export function SystemBanners({ state }: { state: PanelState }) {
  if (state.growth !== "ok")
    return (
      <Banner
        tone="danger"
        title="The growth system's data cannot be read"
        actions={<ReloadButton />}
      >
        Website messages and the Activity log work as usual. The other pages may fail, and agents
        and sending may stand still. The server log has the error.
      </Banner>
    );
  return (
    <>
      {state.killSwitch && (
        <Banner
          tone="danger"
          title="The kill switch is on"
          actions={<TextLink href={links.settings}>Open settings</TextLink>}
        >
          No agent runs, nothing is sent or published, and no mail is read, so an opt-out sent by
          email is not noted yet.
        </Banner>
      )}
      {state.demo && (
        <Banner
          tone="warning"
          title="Demo data is loaded"
          actions={<TextLink href={links.pipeline}>Clear it in Pipeline</TextLink>}
        >
          The companies and people are fictional. Until it is cleared, no agent runs, no mail is
          read, and nothing is sent or published.
        </Banner>
      )}
    </>
  );
}

/** Takes the place of the page when there is no database to read. */
export function DatabaseProblem({ database }: { database: "missing" | "down" }) {
  return database === "missing" ? (
    <Banner tone="danger" title="No database is configured">
      Set the DATABASE_URL environment variable to a Postgres database and redeploy. The tables are
      made on first use.
    </Banner>
  ) : (
    <Banner tone="danger" title="The database does not answer" actions={<ReloadButton />}>
      DATABASE_URL is set, but the panel could not read from it. Agents and sending stand still too
      until it is back. The server log has the error.
    </Banner>
  );
}
