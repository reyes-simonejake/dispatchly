import { Injectable } from "@nestjs/common";
import type { PriceListItem, PriceListQuery } from "@dispatchly/shared";
import type { Prisma } from "@prisma/client";
import { DbContextService } from "../db/db-context.service.js";

/** Read-only price list for the quote form. Prices are VAT-exclusive minor units; the quote service still reads its own prices. */
@Injectable()
export class PricingService {
  constructor(private readonly db: DbContextService) {}

  async list(query: PriceListQuery): Promise<PriceListItem[]> {
    const where: Prisma.PriceItemWhereInput = {
      active: true,
      ...(query.serviceId ? { serviceId: query.serviceId } : {}),
      ...(query.cityId ? { OR: [{ cityId: null }, { cityId: query.cityId }] } : {}),
    };
    const rows = await this.db.tx.priceItem.findMany({
      where,
      orderBy: [{ service: { name: "asc" } }, { kind: "asc" }, { unitPriceMinor: "asc" }, { id: "asc" }],
      take: 500,
      select: { id: true, serviceId: true, cityId: true, kind: true, name: true, sizeLabel: true, unitPriceMinor: true, service: { select: { name: true } } },
    });
    return rows.map((r) => ({ id: r.id, serviceId: r.serviceId, serviceName: r.service.name, cityId: r.cityId, kind: r.kind, name: r.name, sizeLabel: r.sizeLabel, unitPriceMinor: r.unitPriceMinor, currency: "PHP" as const }));
  }
}
