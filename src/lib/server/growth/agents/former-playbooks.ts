import "server-only";
import type { AgentId } from "@/lib/growth/types";

/**
 * Starting texts that an earlier version of the code gave an agent, oldest first and word for word. A playbook that
 * still is one of them was never changed by anybody, so ensureSeedPlaybooks may put the present starting text in its
 * place. Whoever changes a starting text adds the one before to this list; tests/growth/playbook-seeds.test.ts fails
 * until that is done. A text in this list is never corrected: it would no longer be the one that databases hold.
 */
export const FORMER_PLAYBOOKS: Partial<Record<AgentId, readonly string[]>> = {
  outreach: [
    // From before every message was written one at a time, on research of its own.
    `### Opening variants for first emails
Rotate these and use the label as the draft's variant.
- fact-first: open with the dated fact in one sentence, then what it usually means for someone in their role, then the offer and the ask.
- problem-first: open with the problem a person in that role has at such a moment, in one sentence, then the fact that made you think of them, then the offer and the ask.
- question-first: open with one question about the fact that they could answer from memory, say why you ask, then the offer. The opening question is also the ask, so end without another.

### Shape of the touches
1. First email: the fact, the consequence, the offer, the ask. Three or four short paragraphs.
2. Second email: one new thing in two or three sentences, then an easy question. Start with the new thing. Label new-angle for another consequence or fact, other-offer for a different way of working together. An audit is a good second offer after a delivery pitch; end-to-end delivery is a good one after engineers in the team.
3. Third email: one thought they can use even if they never answer, that this is the last email, and that they can write whenever it becomes relevant. Label close.

### Subject lines
- The thing in question, as they would name it: the role, the product, the migration.
- That thing plus a plain word for the topic, such as hiring, capacity, launch or timeline.
- Two to six words, sentence case, no company slogans and no question mark unless the variant is question-first.

### The ask, by segment
- scaleup-hiring: whether extra senior engineers would help while the open roles are being filled.
- agency-overflow: whether they ever bring in outside engineers when a project is larger than the bench.
- midmarket-modernisation: whether an outside view of the old system would be useful before the next step is decided.
- ai-product: whether the hard part right now is building the feature or getting it reliable enough to ship.
- gulf-digital: whether the team for the programme is in place or still being put together.
- A general mailbox, any segment: whether they could pass this to the person who owns the topic.

### What to lead with
- Open roles: speed and the trial, since they are already comparing the cost of waiting.
- Funding: how soon the roadmap can start moving, not the money.
- A new technical leader: a small, low-commitment first step, such as an audit, since they are still forming a view.
- A launch or migration date: the time between now and that date.

### LinkedIn note
A greeting with the first name, who is writing in one clause, the fact and why it interests someone in the same field, and that you would like to connect. Two or three sentences, and nothing about what we sell, what they may need or a call.
`,
  ],
};
