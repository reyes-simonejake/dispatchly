import { NavLink, useLocation } from "react-router";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  useSidebar,
} from "@/components/ui/sidebar";
import { labelFor, navFor } from "@/lib/nav";
import { useSession } from "@/lib/session";
import { RoleSwitcher } from "./role-switcher";

function Wordmark() {
  return (
    <div className="flex items-center gap-2 px-1 py-1">
      {/* Provisional mark: a route line between two stops. */}
      <svg viewBox="0 0 32 32" className="size-8 shrink-0" aria-hidden>
        <rect width="32" height="32" rx="16" className="fill-ink" />
        <path d="M10 21.5c0-5.5 12-6.5 12-11" fill="none" className="stroke-ink-foreground" strokeWidth="2.25" strokeLinecap="round" />
        <circle cx="10" cy="21.5" r="2.5" className="fill-ink-foreground" />
        <circle cx="22" cy="10.5" r="2.5" className="fill-primary" />
      </svg>
      <span translate="no" className="truncate text-base font-medium tracking-tight group-data-[collapsible=icon]:hidden">
        Dispatchly
      </span>
    </div>
  );
}

export function AppSidebar() {
  const { persona } = useSession();
  const { pathname } = useLocation();
  const { isMobile, setOpenMobile } = useSidebar();
  const items = navFor(persona.role);

  return (
    <Sidebar collapsible="icon" aria-label="Main">
      <SidebarHeader>
        <Wordmark />
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupContent>
            <SidebarMenu className="gap-1.5">
              {items.map((item) => {
                const label = labelFor(item, persona.role);
                const active = pathname === item.path || pathname.startsWith(`${item.path}/`);
                return (
                  <SidebarMenuItem key={item.id}>
                    <SidebarMenuButton
                      asChild
                      isActive={active}
                      tooltip={label}
                      className="h-10 rounded-full md:h-9 data-[active=true]:bg-ink data-[active=true]:text-ink-foreground data-[active=true]:hover:bg-ink data-[active=true]:hover:text-ink-foreground group-data-[collapsible=icon]:size-9! group-data-[collapsible=icon]:justify-center"
                    >
                      <NavLink to={item.path} onClick={() => isMobile && setOpenMobile(false)}>
                        <item.icon aria-hidden />
                        <span>{label}</span>
                      </NavLink>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                );
              })}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter>
        <RoleSwitcher />
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}
