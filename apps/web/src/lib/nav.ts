import type { Role } from "@dispatchly/shared";
import {
  BookUser,
  CalendarDays,
  ClipboardList,
  FileText,
  Inbox,
  LayoutDashboard,
  type LucideIcon,
  ReceiptText,
  HandCoins,
  HardHat,
  Wallet,
  Settings,
  Sun,
} from "lucide-react";

export type RouteId = "dashboard" | "today" | "leads" | "quotes" | "calendar" | "jobs" | "customers" | "invoices" | "pay" | "mypay" | "staff" | "settings";

export interface NavItem {
  id: RouteId;
  path: `/${string}`;
  icon: LucideIcon;
  /** Label per role; a role missing here has no access to the route. */
  labels: Partial<Record<Role, string>>;
  /** Roles that may open it but reach it from another screen, so it takes no place in the menu. */
  notInMenu?: Role[];
  /** Rail placement: utility items (settings) sit in the bottom group. */
  group?: "main" | "utility";
  /** One line on what the screen is for; shown in the palette and page header. */
  description: string;
}

/**
 * Which roles see which screens. This drives navigation and the permission-denied
 * state only: the API enforces the same rules (and RLS backs it).
 */
export const NAV: readonly NavItem[] = [
  { id: "dashboard", path: "/dashboard", icon: LayoutDashboard, labels: { ADMIN: "Dashboard", CITY_MANAGER: "Dashboard" }, description: "What the business earns, which ads pay for themselves, and what needs you." },
  { id: "today", path: "/today", icon: Sun, labels: { STAFF: "Today", SUBCONTRACTOR: "Today" }, description: "Your cleanings for today, in order." },
  { id: "leads", path: "/leads", icon: Inbox, labels: { ADMIN: "Inquiries", CITY_MANAGER: "Inquiries" }, description: "People asking about a cleaning. Reply fast: quick replies book more jobs." },
  { id: "quotes", path: "/quotes", icon: FileText, labels: { ADMIN: "Quotes", CITY_MANAGER: "Quotes" }, description: "Prices you have worked out for customers: drafts, sent, and answered." },
  { id: "calendar", path: "/calendar", icon: CalendarDays, labels: { ADMIN: "Calendar", CITY_MANAGER: "Calendar" }, description: "Who is cleaning where, and when, for one day at a time." },
  { id: "jobs", path: "/jobs", icon: ClipboardList, labels: { ADMIN: "Jobs", CITY_MANAGER: "Jobs", STAFF: "My jobs", SUBCONTRACTOR: "My jobs" }, description: "Every cleaning job: booked, happening now, finished or paid." },
  { id: "customers", path: "/customers", icon: BookUser, labels: { ADMIN: "Customers", CITY_MANAGER: "Customers" }, description: "Everyone who has booked with you, and what they’ve spent." },
  { id: "invoices", path: "/invoices", icon: ReceiptText, labels: { ADMIN: "Invoices", CITY_MANAGER: "Invoices" }, description: "Bills you’ve made, who has paid and who is late." },
  { id: "pay", path: "/pay", icon: HandCoins, labels: { ADMIN: "Pay", CITY_MANAGER: "Pay" }, description: "Commission and partner payouts, twice a month." },
  { id: "mypay", path: "/my-pay", icon: Wallet, labels: { CITY_MANAGER: "My pay", STAFF: "My pay", SUBCONTRACTOR: "My pay" }, notInMenu: ["CITY_MANAGER"], description: "What you’ve earned and when it was paid." },
  { id: "staff", path: "/staff", icon: HardHat, labels: { ADMIN: "Team", CITY_MANAGER: "Team" }, description: "Your cleaners and partner teams, and the cleanings each one does." },
  { id: "settings", path: "/settings", icon: Settings, group: "utility", labels: { ADMIN: "Settings" }, description: "Your business details, cities and reply-time goal." },
];

/** With a real API only these screens have endpoints so far; the demo mock has all of them. */
export const isConnected = (id: RouteId) => __USE_MOCKS__ || id === "dashboard" || id === "leads" || id === "quotes" || id === "customers" || id === "calendar" || id === "jobs" || id === "today" || id === "invoices" || id === "pay" || id === "mypay";
/** The real API also lets a cleaner read their own inquiries and their customers. */
const REAL_ONLY: Partial<Record<RouteId, Partial<Record<Role, string>>>> = { leads: { STAFF: "My inquiries" }, customers: { STAFF: "Customers" }, quotes: { STAFF: "Quotes" } };
const labelsOf = (item: NavItem) => (__USE_MOCKS__ ? item.labels : { ...item.labels, ...REAL_ONLY[item.id] });

export const canAccess = (role: Role, id: RouteId) => {
  const item = NAV.find((i) => i.id === id);
  return Boolean(item && labelsOf(item)[role]);
};
export const navFor = (role: Role) => NAV.filter((item) => isConnected(item.id) && labelsOf(item)[role] && !item.notInMenu?.includes(role));
export const navItem = (id: RouteId) => NAV.find((item) => item.id === id) as NavItem;
export const labelFor = (item: NavItem, role: Role) => labelsOf(item)[role] ?? item.labels.ADMIN ?? item.id;

/** Crew roles land on a phone-first "today" view; managers on the dashboard. */
export const NO_SCREENS_PATH = "/welcome";
export const homePath = (role: Role) => {
  // With the real API, a role lands on the first screen it may use. A role with none (a partner team, for now) gets a plain "nothing here yet" page.
  if (!__USE_MOCKS__) return navFor(role)[0]?.path ?? NO_SCREENS_PATH;
  return role === "STAFF" || role === "SUBCONTRACTOR" ? "/today" : "/dashboard";
};

export const ROLE_LABEL: Record<Role, string> = {
  ADMIN: "Owner",
  CITY_MANAGER: "City manager",
  STAFF: "Cleaner",
  SUBCONTRACTOR: "Partner team",
};
