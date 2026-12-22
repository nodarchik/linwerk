import { PageScope } from "@/components/layout/PageScope";
import { ModalProvider } from "@/components/Modal";
import { Request } from "@/components/sections/request/Request";
import { RequestSent } from "@/components/sections/request/RequestSent";
import { pageMeta } from "@/lib/seo";

export const metadata = pageMeta({
  title: "Request engineers",
  description:
    "Tell Linwerk the role, the stack and how many engineers you need. We reply within two business days with matched CVs.",
  path: "/request",
});

export default function RequestPage() {
  return (
    <>
      <PageScope page="request" />
      <ModalProvider>
        <main>
          <Request />
        </main>
        <RequestSent />
      </ModalProvider>
    </>
  );
}
