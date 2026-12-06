import type { Role } from "@dispatchly/shared";
import {
  CalendarDays,
  ClipboardList,
  Inbox,
  LayoutDashboard,
  type LucideIcon,
  ReceiptText,
  Settings,
  Sun,
  Users,
  UsersRound,
} from "lucide-react";

export type RouteId = "dashboard" | "today" | "leads" | "calendar" | "jobs" | "customers" | "invoices" | "staff" | "settings";

export interface NavItem {
  id: RouteId;
  path: `/${string}`;
  icon: LucideIcon;
  /** Label per role; a role missing here has no access to the route. */
  labels: Partial<Record<Role, string>>;
  /** One line on what the screen is for; shown in the palette and page header. */
  description: string;
}

/**
 * Which roles see which screens. This drives navigation and the permission-denied
 * state only: the API enforces the same rules (and RLS backs it).
 */
export const NAV: readonly NavItem[] = [
  { id: "dashboard", path: "/dashboard", icon: LayoutDashboard, labels: { ADMIN: "Dashboard", CITY_MANAGER: "Dashboard" }, description: "Revenue, jobs and lead response at a glance." },
  { id: "today", path: "/today", icon: Sun, labels: { STAFF: "Today", SUBCONTRACTOR: "Today" }, description: "Your jobs for today, in order." },
  { id: "leads", path: "/leads", icon: Inbox, labels: { ADMIN: "Leads", CITY_MANAGER: "Leads" }, description: "New enquiries, who owns them and when they need a reply." },
  { id: "calendar", path: "/calendar", icon: CalendarDays, labels: { ADMIN: "Calendar", CITY_MANAGER: "Calendar", STAFF: "My schedule" }, description: "Bookings by day and by crew member." },
  { id: "jobs", path: "/jobs", icon: ClipboardList, labels: { ADMIN: "Jobs", CITY_MANAGER: "Jobs", STAFF: "My jobs", SUBCONTRACTOR: "My jobs" }, description: "Every job and where it is: scheduled, in progress, done or paid." },
  { id: "customers", path: "/customers", icon: UsersRound, labels: { ADMIN: "Customers", CITY_MANAGER: "Customers" }, description: "Customer records and their history." },
  { id: "invoices", path: "/invoices", icon: ReceiptText, labels: { ADMIN: "Invoices", CITY_MANAGER: "Invoices", SUBCONTRACTOR: "My invoices" }, description: "Invoices sent, paid and overdue." },
  { id: "staff", path: "/staff", icon: Users, labels: { ADMIN: "Staff", CITY_MANAGER: "Staff" }, description: "Cleaners, crews and subcontractors, and what they cover." },
  { id: "settings", path: "/settings", icon: Settings, labels: { ADMIN: "Settings" }, description: "Company details, cities and lead response rules." },
];

export const navFor = (role: Role) => NAV.filter((item) => item.labels[role]);
export const canAccess = (role: Role, id: RouteId) => Boolean(NAV.find((item) => item.id === id)?.labels[role]);
export const navItem = (id: RouteId) => NAV.find((item) => item.id === id) as NavItem;
export const labelFor = (item: NavItem, role: Role) => item.labels[role] ?? item.labels.ADMIN ?? item.id;

/** Crew roles land on a phone-first "today" view; managers on the dashboard. */
export const homePath = (role: Role) => (role === "STAFF" || role === "SUBCONTRACTOR" ? "/today" : "/dashboard");

export const ROLE_LABEL: Record<Role, string> = {
  ADMIN: "Admin",
  CITY_MANAGER: "City manager",
  STAFF: "Staff",
  SUBCONTRACTOR: "Subcontractor",
};
