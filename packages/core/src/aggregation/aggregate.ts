import Decimal from "decimal.js";
import type { StockMaster, StockMasterSector } from "../inspection/types";
import { checkStockCode, parseDividendPerShare, parseHoldingNumber } from "../inspection/values";
import type {
  AggregationRejection,
  HoldingRow,
  HoldingsAggregation,
  SectorComposition,
  SectorShare,
} from "./types";

const Arithmetic = Decimal.clone({ precision: 64, rounding: Decimal.ROUND_DOWN });

interface SectorTotal {
  readonly sector: StockMasterSector | null;
  value: Decimal;
}

function readSector(
  value: unknown,
  axis: "sector17" | "sector33",
): StockMasterSector | null | undefined {
  if (value === null) return null;
  if (typeof value !== "object") return undefined;
  const { code, name } = value as StockMasterSector;
  if (
    typeof code !== "string" ||
    !(axis === "sector17" ? /^(?:[1-9]|1[0-7])$/ : /^[1-9][0-9]{0,3}$/).test(code) ||
    typeof name !== "string"
  )
    return undefined;
  return { code, name };
}

function addSector(
  totals: Map<string | null, SectorTotal>,
  sector: StockMasterSector | null,
  value: Decimal,
): void {
  const code = sector?.code ?? null;
  const existing = totals.get(code);
  if (existing === undefined) totals.set(code, { sector, value });
  else existing.value = existing.value.plus(value);
}

function composition(
  totals: ReadonlyMap<string | null, SectorTotal>,
  total: Decimal,
  masterSectors: ReadonlyMap<string, StockMasterSector>,
): SectorComposition {
  if (total.isZero()) return { status: "not_computable", sectors: [] };
  const sectors: SectorShare[] = [...totals.values()].map(({ sector, value }) => {
    const ratio = value
      .times("100")
      .div(total)
      .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
      .toFixed(2);
    return sector === null
      ? { code: null, name: null, ratio, held: true }
      : { code: sector.code, name: sector.name, ratio, held: true };
  });
  sectors.sort((left, right) => {
    const byRatio = new Arithmetic(right.ratio).comparedTo(left.ratio);
    if (byRatio !== 0) return byRatio;
    if (left.code === null) return right.code === null ? 0 : 1;
    if (right.code === null) return -1;
    return Number(left.code) - Number(right.code);
  });
  // Sectors with no holdings follow the held rows, in numeric code order.
  const unheld = [...masterSectors.values()]
    .filter(({ code }) => !totals.has(code))
    .sort((left, right) => Number(left.code) - Number(right.code));
  for (const { code, name } of unheld) sectors.push({ code, name, ratio: "0.00", held: false });
  return { status: "computed", sectors };
}

export function aggregateHoldings(
  rows: readonly HoldingRow[],
  stockMaster: StockMaster,
): AggregationRejection | HoldingsAggregation {
  let reason: AggregationRejection["reason"] = "invalid_input";
  try {
    if (!Array.isArray(rows)) return { kind: "rejected", reason };
    reason = "invalid_stock_master";
    if (!(stockMaster instanceof Map)) return { kind: "rejected", reason };
    reason = "invalid_input";
    // The two checks above narrow the contents to any, so take the declared types back.
    const holdings: readonly HoldingRow[] = rows;
    const master: StockMaster = stockMaster;

    let totalAssetValue = new Arithmetic("0");
    let lowerDividend = new Arithmetic("0");
    let upperDividend = new Arithmetic("0");
    const sector17Totals = new Map<string | null, SectorTotal>();
    const sector33Totals = new Map<string | null, SectorTotal>();
    for (const row of holdings) {
      if (row === null || typeof row !== "object") return { kind: "rejected", reason };
      const { stockCode, holdingCount, currentPrice, dividendPerShare } = row;
      if (
        typeof stockCode !== "string" ||
        checkStockCode(stockCode) !== null ||
        typeof holdingCount !== "string" ||
        typeof currentPrice !== "string" ||
        typeof dividendPerShare !== "string"
      )
        return { kind: "rejected", reason };
      const count = parseHoldingNumber(holdingCount);
      const price = parseHoldingNumber(currentPrice);
      const dividend = parseDividendPerShare(dividendPerShare);
      if (count === null || price === null || dividend === null)
        return { kind: "rejected", reason };

      reason = "invalid_stock_master";
      let sector17: StockMasterSector | null = null;
      let sector33: StockMasterSector | null = null;
      if (master.has(stockCode)) {
        const entry = master.get(stockCode);
        if (entry === null || typeof entry !== "object") return { kind: "rejected", reason };
        const parsed17 = readSector(entry.sector17, "sector17");
        const parsed33 = readSector(entry.sector33, "sector33");
        if (parsed17 === undefined || parsed33 === undefined) return { kind: "rejected", reason };
        sector17 = parsed17;
        sector33 = parsed33;
      }
      reason = "invalid_input";

      const shares = new Arithmetic(count);
      const assetValue = shares.times(price);
      totalAssetValue = totalAssetValue.plus(assetValue);
      lowerDividend = lowerDividend.plus(shares.times(dividend.lower));
      upperDividend = upperDividend.plus(shares.times(dividend.upper ?? dividend.lower));
      addSector(sector17Totals, sector17, assetValue);
      addSector(sector33Totals, sector33, assetValue);
    }

    // Every sector the master knows, so that sectors without holdings can be listed too.
    reason = "invalid_stock_master";
    const masterSectors17 = new Map<string, StockMasterSector>();
    const masterSectors33 = new Map<string, StockMasterSector>();
    for (const entry of master.values()) {
      if (entry === null || typeof entry !== "object") return { kind: "rejected", reason };
      const parsed17 = readSector(entry.sector17, "sector17");
      const parsed33 = readSector(entry.sector33, "sector33");
      if (parsed17 === undefined || parsed33 === undefined) return { kind: "rejected", reason };
      if (parsed17 !== null && !masterSectors17.has(parsed17.code)) {
        masterSectors17.set(parsed17.code, parsed17);
      }
      if (parsed33 !== null && !masterSectors33.has(parsed33.code)) {
        masterSectors33.set(parsed33.code, parsed33);
      }
    }
    reason = "invalid_input";

    return {
      kind: "aggregation",
      totalAssetValue: totalAssetValue.toFixed(),
      annualDividend: { lower: lowerDividend.toFixed(), upper: upperDividend.toFixed() },
      sector17: composition(sector17Totals, totalAssetValue, masterSectors17),
      sector33: composition(sector33Totals, totalAssetValue, masterSectors33),
    };
  } catch {
    return { kind: "rejected", reason };
  }
}
