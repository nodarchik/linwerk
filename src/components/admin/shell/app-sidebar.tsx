"use client";

import {
  BookOpen,
  Bot,
  Building2,
  FileText,
  GraduationCap,
  History,
  Inbox,
  LayoutDashboard,
  LogOut,
  MessageSquare,
  Newspaper,
  Send,
  Settings,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  useSidebar,
} from "@/components/ui/sidebar";
import { count } from "@/lib/admin/format";
import { links, sectionOf, SECTIONS, type SectionKey } from "@/lib/admin/links";

const ICONS: Record<SectionKey, LucideIcon> = {
  overview: LayoutDashboard,
  outreach: Send,
  inbox: Inbox,
  content: Newspaper,
  pipeline: Building2,
  agents: Bot,
  reports: FileText,
  learning: GraduationCap,
  messages: MessageSquare,
  activity: History,
  settings: Settings,
  guide: BookOpen,
};

/** The panel's menu: a rail that folds to icons on a desktop, a sheet on a phone. */
export function AppSidebar({
  waiting,
  signOut,
}: {
  waiting: Partial<Record<SectionKey, number>>;
  signOut: () => Promise<void>;
}) {
  const section = sectionOf(usePathname());
  const { setOpenMobile } = useSidebar();
  return (
    <Sidebar collapsible="icon">
      {/* A landmark, so that nothing of the menu lies outside one. */}
      <SidebarHeader
        role="navigation"
        aria-label="Start"
        className="h-14 justify-center border-b border-sidebar-border"
      >
        <Link
          href={links.overview}
          onClick={() => setOpenMobile(false)}
          className="flex items-center gap-2 rounded-md px-1 text-sm font-semibold outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
        >
          <img src="/brand/favicon.svg" alt="" width={24} height={24} className="size-6 shrink-0" />
          <span className="group-data-[collapsible=icon]:sr-only">Linwerk admin</span>
        </Link>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupContent>
            <nav aria-label="Sections">
              <SidebarMenu>
                {SECTIONS.map(({ key, label, href }) => {
                  const Icon = ICONS[key];
                  const n = waiting[key] ?? 0;
                  return (
                    <SidebarMenuItem key={key}>
                      <SidebarMenuButton
                        asChild
                        isActive={key === section}
                        tooltip={n ? `${label}, ${count(n)} waiting` : label}
                      >
                        <Link
                          href={href}
                          aria-current={key === section ? "page" : undefined}
                          onClick={() => setOpenMobile(false)}
                        >
                          <Icon aria-hidden />
                          <span>
                            {label}
                            {n > 0 && <span className="sr-only">, {count(n)} waiting</span>}
                          </span>
                        </Link>
                      </SidebarMenuButton>
                      {n > 0 && (
                        <SidebarMenuBadge
                          aria-hidden
                          className="bg-sidebar-primary text-sidebar-primary-foreground peer-hover/menu-button:text-sidebar-primary-foreground peer-data-[active=true]/menu-button:text-sidebar-primary-foreground"
                        >
                          {count(n)}
                        </SidebarMenuBadge>
                      )}
                    </SidebarMenuItem>
                  );
                })}
              </SidebarMenu>
            </nav>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter className="border-t border-sidebar-border">
        <form action={signOut}>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton type="submit" tooltip="Sign out">
                <LogOut aria-hidden />
                <span>Sign out</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </form>
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}
