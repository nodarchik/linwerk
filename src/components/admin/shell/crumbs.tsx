"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  createContext,
  Fragment,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { crumbsFor } from "@/lib/admin/links";

const LabelContext = createContext<string | null>(null);
const SetLabelContext = createContext<(label: string | null) => void>(() => {});

export function CrumbProvider({ children }: { children: ReactNode }) {
  const [label, setLabel] = useState<string | null>(null);
  return (
    <SetLabelContext value={setLabel}>
      <LabelContext value={label}>{children}</LabelContext>
    </SetLabelContext>
  );
}

/** On a detail page, names the last breadcrumb: <CrumbLabel>{company.name}</CrumbLabel>. It draws nothing itself. */
export function CrumbLabel({ children }: { children: string }) {
  const setLabel = useContext(SetLabelContext);
  useEffect(() => {
    setLabel(children);
    return () => setLabel(null);
  }, [children, setLabel]);
  return null;
}

export function Crumbs() {
  const pathname = usePathname();
  const label = useContext(LabelContext);
  const trail = useMemo(() => crumbsFor(pathname, label), [pathname, label]);
  return (
    <Breadcrumb className="min-w-0">
      <BreadcrumbList className="flex-nowrap">
        {trail.map((crumb, i) => {
          const last = i === trail.length - 1;
          return (
            <Fragment key={crumb.href}>
              {i > 0 && <BreadcrumbSeparator />}
              <BreadcrumbItem className={last ? "min-w-0" : "shrink-0"}>
                {last ? (
                  <BreadcrumbPage className="truncate">{crumb.label}</BreadcrumbPage>
                ) : (
                  <BreadcrumbLink asChild>
                    <Link href={crumb.href}>{crumb.label}</Link>
                  </BreadcrumbLink>
                )}
              </BreadcrumbItem>
            </Fragment>
          );
        })}
      </BreadcrumbList>
    </Breadcrumb>
  );
}
