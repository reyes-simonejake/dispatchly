# backend -> frontend
No contract change. A stored routing decision of an older shape now returns `openLeads`, `capacity` and `weight` as 0 in `candidates`; treat capacity 0 as "unknown" in the routing panel. For STAFF, `events` no longer contains ASSIGNED lines for earlier owners, so no frontend filter is needed.
