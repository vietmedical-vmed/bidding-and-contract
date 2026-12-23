// Types and helpers for the contract-api pages (ported from contract-management's dashboard).

/** A row of contract_expiry_view. */
export type Contract = {
  ma_hd: string;
  so_hd: string | null;
  /** Head office when the contract is a branch's (pairs declared in sale-target). */
  ma_kh: string | null;
  ten_kh: string | null;
  /** Code and name written on the contract itself. */
  ma_kh_goc?: string | null;
  ten_kh_goc?: string | null;
  loai_bv: string | null;
  mien: string | null;
  ngay_ky: string | null;
  thoi_han: string | null;
  days_remaining: number | null;
  ten_ps: string | null;
  ten_so: string | null;
  /** Product groups of the contract's items; only on list-contracts. */
  nhom_sp_list?: string[];
  /** Some item rows carry the placeholder code IMPLANT; only on list-contracts. */
  has_implant?: boolean;
};

/** A row of contract_items_remaining_view (plus fy_sold from contract-detail). */
export type ContractItem = {
  id: number;
  ma_hd: string;
  so_hd: string | null;
  ten_kh: string | null;
  ma_chung: string | null;
  ma_ncc: string | null;
  ten_hang_hoa: string | null;
  don_gia: number | null;
  /** Product group of ma_chung; only on contract-detail. */
  nhom_sp?: string | null;
  so_luong_hd: number | null;
  so_luong_da_ban: number | null;
  so_luong_con_lai: number | null;
  /** Contract end date; only on the dashboard quantity alerts. */
  thoi_han?: string | null;
  is_bv_tu?: boolean;
  fy_sold?: Record<string, number>;
};

export type Summary = {
  total_contracts: number;
  con_han_count: number;
  sap_het_han_count: number;
  het_han_count: number;
  ky_moi_count: number;
  max_warn_days: number;
  fy_label: string;
  expiry_alerts: Contract[];
  quantity_alerts: ContractItem[];
  quantity_warn_pct: number;
  last_invoice_date: string | null;
};

export type ContractList = { data: Contract[]; total: number; bu_list: string[]; nhom_sp_list: string[] };

export type ContractDetail = { contract: Contract; items: ContractItem[]; fy_list: { fy: number; label: string }[] };

/** An invoice line (hoa_don_bovattu row) sold under a contract; from contract-invoices. */
export type InvoiceLine = {
  id: number;
  ngay_tai_lieu: string | null;
  /** Invoice number. */
  so_tai_lieu: string | null;
  so_eo: string | null;
  ma_chung: string | null;
  ma_vat_tu: string | null;
  san_pham: string | null;
  ten_vat_tu: string | null;
  don_vi: string | null;
  so_luong: number | null;
  tong_gia_ban: number | null;
  ten_nhan_vien: string | null;
  /** The line's ma_chung is one of the contract's items (else it counts in no item's sales). */
  in_contract: boolean;
};

export type ContractInvoices = { so_hd: string | null; lines: InvoiceLine[] };

/** The regions contract_contracts uses. */
export const MIEN_OPTIONS = ["Miền Bắc", "Miền Nam"];

/**
 * Contract status inside the current fiscal year (April → March), as contract-api counts it.
 * The four statuses split "all"; swatches follow the bidding palette (blue = active, grey = over).
 */
export const STATUSES = [
  { key: "all", label: "Tất cả", count: "total_contracts", swatch: "", sub: "" },
  { key: "con_han", label: "Còn hạn", count: "con_han_count", swatch: "bg-won", sub: "Không hết hạn trong năm" },
  { key: "ky_moi", label: "Ký mới", count: "ky_moi_count", swatch: "bg-blue-300", sub: "Ký mới trong năm" },
  { key: "sap_het", label: "Sắp hết hạn", count: "sap_het_han_count", swatch: "bg-amber-500", sub: "Hết hạn trong năm, chưa hết" },
  { key: "het_han", label: "Hết hạn", count: "het_han_count", swatch: "bg-pending", sub: "Đã hết hạn trong năm" },
] as const;

export type StatusKey = (typeof STATUSES)[number]["key"];

/** BU, nhóm SP and miền come from the URL (header filter row); the API reads "" as no filter. */
export function parseContractFilters(sp: URLSearchParams) {
  const mien = sp.get("mien") ?? "";
  return {
    bu: sp.get("bu") ?? "",
    nhom_sp: sp.get("nhom") ?? "",
    mien: MIEN_OPTIONS.includes(mien) ? mien : "",
  };
}

/** Share of the contract quantity already sold, 0–100. */
export function usedPct(it: Pick<ContractItem, "so_luong_hd" | "so_luong_con_lai">): number | null {
  const total = it.so_luong_hd ?? 0;
  if (total <= 0) return null;
  return Math.min(100, Math.max(0, Math.round(((total - (it.so_luong_con_lai ?? 0)) / total) * 100)));
}

/**
 * Older contracts list a whole implant set under the placeholder mã chung IMPLANT. Sales are matched
 * to items by mã chung and invoices carry the real codes, so these rows match no sale: "Đã bán"
 * stays 0 and the quantity left is meaningless. contract-api's has_implant uses the same test.
 */
export const IMPLANT_HINT = "Hợp đồng cũ ghi mã IMPLANT: không xác định được sản phẩm và số lượng bán";

export function isImplant(it: Pick<ContractItem, "ma_chung">): boolean {
  return it.ma_chung?.trim().toUpperCase() === "IMPLANT";
}

/** yyyy-mm-dd[...] -> dd/mm/yyyy without going through Date (no timezone shift). */
export function fmtDate(v: string | null | undefined): string {
  return v ? v.slice(0, 10).split("-").reverse().join("/") : "—";
}

export function fmtMoney(n: number | null | undefined): string {
  return n ? `${n.toLocaleString("vi-VN")} đ` : "—";
}

/** "Chi nhánh: name (code)" when the contract is a branch's shown under its head office, else null. */
export function branchLabel(c: Partial<Pick<Contract, "ma_kh" | "ma_kh_goc" | "ten_kh_goc">>): string | null {
  if (!c.ma_kh_goc || c.ma_kh_goc === c.ma_kh) return null;
  return `Chi nhánh: ${c.ten_kh_goc || "—"} (${c.ma_kh_goc})`;
}

/** Order of the items inside a contract: common code A→Z (items without one last), then supplier code. */
export function compareItems(
  a: Pick<ContractItem, "ma_chung" | "ma_ncc">,
  b: Pick<ContractItem, "ma_chung" | "ma_ncc">,
): number {
  return (
    Number(!a.ma_chung) - Number(!b.ma_chung) ||
    (a.ma_chung ?? "").localeCompare(b.ma_chung ?? "") ||
    (a.ma_ncc ?? "").localeCompare(b.ma_ncc ?? "")
  );
}
