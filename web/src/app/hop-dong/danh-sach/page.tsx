"use client";

import { useSearchParams } from "next/navigation";
import { Fragment, Suspense, useState } from "react";
import { AppShell, LoadingBlock, RefreshingBar } from "@/components/AppShell";
import { ContractFilters } from "@/components/ContractFilters";
import { ContractInvoicesModal } from "@/components/ContractInvoicesModal";
import { Badge, DaysBadge, NhomBadge, StatusTabs, UsageBar } from "@/components/contractUi";
import { AlertTriangle, ChevronLeft, ChevronRight, Download, Receipt } from "@/components/icons";
import { PageLink } from "@/components/PageLink";
import { SearchBox } from "@/components/SearchBox";
import { api, errorMessage } from "@/lib/api";
import { fmtInt } from "@/lib/bids";
import { downloadContractsXlsx, type ExportFy, type ExportRow } from "@/lib/contractExport";
import {
  branchLabel,
  compareItems,
  fmtDate,
  fmtMoney,
  IMPLANT_HINT,
  isImplant,
  parseContractFilters,
  STATUSES,
  type Contract,
  type ContractDetail,
  type ContractList,
  type StatusKey,
  type Summary,
} from "@/lib/contracts";
import { useApi } from "@/lib/useApi";

const PAGE_SIZE = 15;
const COLUMNS = 9;

export default function ContractListPage() {
  return (
    <Suspense>
      <AppShell module="hop-dong" filters={<ContractFilters />}>
        <ContractListView />
      </AppShell>
    </Suspense>
  );
}

function ContractListView() {
  const params = useSearchParams();
  const f = parseContractFilters(params);
  const rawStatus = params.get("status");
  const status: StatusKey = STATUSES.find((s) => s.key === rawStatus)?.key ?? "all";
  const q = params.get("q") ?? "";
  const page = Math.max(1, Number(params.get("page")) || 1);

  const summary = useApi<Summary>("dashboard-summary", { ...f }, "contract");
  const query = { ...f, status, search: q, page, page_size: PAGE_SIZE };
  const list = useApi<ContractList>("list-contracts", query, "contract");
  const d = list.data;
  const pages = d ? Math.max(1, Math.ceil((d.total ?? 0) / PAGE_SIZE)) : 1;

  /** Current URL with some params changed (undefined removes the param); any change but paging resets the page. */
  const withParams = (changes: Record<string, string | undefined>) => {
    const next = new URLSearchParams(params);
    if (!("page" in changes)) next.delete("page");
    for (const [k, v] of Object.entries(changes)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    return `?${next.toString()}`;
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <SearchBox placeholder="Tìm số HĐ, mã HĐ, khách hàng…" />
        <StatusTabs
          active={status}
          summary={summary.data}
          hrefFor={(key) => withParams({ status: key === "all" ? undefined : key })}
        />
        <span className="ml-auto text-[13px] text-slate-500">{d ? `${fmtInt(d.total ?? 0)} hợp đồng` : ""}</span>
        <ExportButton payload={{ mien: f.mien, bu: f.bu, nhom_sp: f.nhom_sp, status }} />
      </div>

      {list.loading && d && <RefreshingBar />}
      {!d || list.error ? (
        <LoadingBlock error={list.error} />
      ) : (
        <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
          <div className="scroll-shadow overflow-x-auto">
            <table className="w-full min-w-[1100px] border-collapse text-[13px]">
              <thead>
                <tr className="bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
                  <th className="w-8" />
                  <th className="px-3 py-2 text-left font-semibold">Hợp đồng</th>
                  <th className="px-3 py-2 text-left font-semibold">Khách hàng</th>
                  <th className="px-3 py-2 text-left font-semibold">Miền</th>
                  <th className="px-3 py-2 text-left font-semibold">Nhóm sản phẩm</th>
                  <th className="px-3 py-2 text-left font-semibold">Ngày ký</th>
                  <th className="px-3 py-2 text-left font-semibold">Thời hạn</th>
                  <th className="px-3 py-2 text-left font-semibold">Còn lại</th>
                  <th className="px-3 py-2 text-left font-semibold">PS / SO</th>
                </tr>
              </thead>
              {/* Re-keyed on every new result so expanded rows close with the page they belong to. */}
              <ContractRows key={JSON.stringify(query)} rows={d.data ?? []} />
            </table>
          </div>
          <nav className="flex items-center justify-end gap-2 border-t border-slate-100 px-4 py-2 text-[13px]" aria-label="Phân trang">
            <span className="mr-1 text-slate-500">
              Trang {page} / {pages}
            </span>
            <PageLink href={page > 1 ? withParams({ page: String(page - 1) }) : null} label="Trang trước">
              <ChevronLeft size={14} />
            </PageLink>
            <PageLink href={page < pages ? withParams({ page: String(page + 1) }) : null} label="Trang sau">
              <ChevronRight size={14} />
            </PageLink>
          </nav>
        </div>
      )}
    </div>
  );
}

function ContractRows({ rows }: { rows: Contract[] }) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  /** Contract whose invoices are shown in the dialog. */
  const [invoicesOf, setInvoicesOf] = useState<Contract | null>(null);
  const toggle = (maHd: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (!next.delete(maHd)) next.add(maHd);
      return next;
    });

  if (rows.length === 0) {
    return (
      <tbody>
        <tr>
          <td colSpan={COLUMNS} className="px-3 py-10 text-center text-slate-400">
            Không có hợp đồng nào khớp bộ lọc
          </td>
        </tr>
      </tbody>
    );
  }
  return (
    <tbody>
      {rows.map((c, i) => {
        const isOpen = open.has(c.ma_hd);
        return (
          <Fragment key={c.ma_hd}>
            <tr
              onClick={() => toggle(c.ma_hd)}
              className={`cursor-pointer align-top ${isOpen ? "bg-blue-50/60" : `${i % 2 ? "bg-slate-50/50" : "bg-white"} hover:bg-blue-50/40`}`}
            >
              <td className="py-2 pl-2 text-slate-400">
                <ChevronRight size={14} className={`mt-0.5 transition-transform ${isOpen ? "rotate-90" : ""}`} />
              </td>
              <td className="whitespace-nowrap px-3 py-2">
                <div className="flex items-start gap-2">
                  <div>
                    <div className="font-medium text-slate-800">{c.so_hd || "—"}</div>
                    <div className="text-[11px] text-slate-400">{c.ma_hd}</div>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setInvoicesOf(c);
                    }}
                    title="Xem các hóa đơn đã bán theo hợp đồng này"
                    className="ml-auto flex items-center gap-1 rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[11px] text-slate-600 hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700"
                  >
                    <Receipt size={12} />
                    Hóa đơn
                  </button>
                </div>
              </td>
              <td className="max-w-72 px-3 py-2">
                <div className="line-clamp-1 text-slate-800" title={c.ten_kh ?? ""}>
                  {c.ten_kh || "—"}
                </div>
                <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
                  {c.ma_kh}
                  {c.loai_bv && <Badge tone={c.loai_bv === "Công" ? "blue" : "grey"}>{c.loai_bv}</Badge>}
                </div>
                {branchLabel(c) && (
                  <div className="line-clamp-1 text-[11px] text-slate-500" title={branchLabel(c) ?? ""}>
                    {branchLabel(c)}
                  </div>
                )}
              </td>
              <td className="whitespace-nowrap px-3 py-2 text-slate-600">{c.mien || "—"}</td>
              <td className="max-w-64 px-3 py-2">
                {c.nhom_sp_list?.length || c.has_implant ? (
                  <div className="flex flex-wrap gap-1">
                    {c.nhom_sp_list?.map((n) => (
                      <NhomBadge key={n} name={n} />
                    ))}
                    {c.has_implant && <ImplantBadge />}
                  </div>
                ) : (
                  <span className="text-slate-400">—</span>
                )}
              </td>
              <td className="whitespace-nowrap px-3 py-2 tabular-nums text-slate-600">{fmtDate(c.ngay_ky)}</td>
              <td className="whitespace-nowrap px-3 py-2 tabular-nums text-slate-600">{fmtDate(c.thoi_han)}</td>
              <td className="whitespace-nowrap px-3 py-2">
                <DaysBadge days={c.days_remaining} />
              </td>
              <td className="whitespace-nowrap px-3 py-2">
                <div className="text-slate-800">{c.ten_ps || "—"}</div>
                <div className="text-[11px] text-slate-400">{c.ten_so}</div>
              </td>
            </tr>
            {isOpen && <ContractItems maHd={c.ma_hd} />}
          </Fragment>
        );
      })}
      {/* A portal: clicks inside it bubble through tbody, not through a row's toggle. */}
      <ContractInvoicesModal contract={invoicesOf} onClose={() => setInvoicesOf(null)} />
    </tbody>
  );
}

/** Marks a contract or item that uses the placeholder code IMPLANT (no sales can be matched). */
function ImplantBadge() {
  return (
    <span
      title={IMPLANT_HINT}
      className="inline-flex items-center gap-1 whitespace-nowrap rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium text-amber-800"
    >
      <AlertTriangle size={11} />
      Mã IMPLANT
    </span>
  );
}

/** Items of one contract with the quantity sold in each fiscal year it spans. */
function ContractItems({ maHd }: { maHd: string }) {
  const detail = useApi<ContractDetail>("contract-detail", { ma_hd: maHd }, "contract");
  const d = detail.data;
  const fyList = d?.fy_list ?? [];
  const items = [...(d?.items ?? [])].sort(compareItems);

  const implantRows = items.filter(isImplant).length;

  const num = "px-2 py-1.5 text-right tabular-nums";
  /** IMPLANT rows match no sale, so their sold and left figures would only mislead. */
  const unknown = <span className="text-slate-400" title={IMPLANT_HINT}>—</span>;
  return (
    <tr>
      <td colSpan={COLUMNS} className="border-b border-slate-200 bg-slate-50 px-3 py-2.5 pl-9">
        {!d ? (
          <div className={`py-4 text-center text-[12px] ${detail.error ? "text-red-600" : "text-slate-400"}`}>
            {detail.error ? `Lỗi: ${detail.error}` : "Đang tải sản phẩm…"}
          </div>
        ) : items.length === 0 ? (
          <div className="py-4 text-center text-[12px] text-slate-400">Không có sản phẩm</div>
        ) : (
          <div className="overflow-hidden rounded-md border border-slate-200 bg-white">
            {implantRows > 0 && (
              <div className="flex items-start gap-1.5 border-b border-amber-200 bg-amber-50 px-3 py-2 text-[12px] text-amber-900">
                <AlertTriangle size={13} className="mt-0.5 shrink-0 text-amber-600" />
                <span>
                  {fmtInt(implantRows)} dòng ghi mã <b>IMPLANT</b> thay vì mã sản phẩm, nên không xác định được sản phẩm và
                  số lượng đã bán. Vui lòng đối chiếu với hợp đồng gốc và hóa đơn trước khi xuất hàng.
                </span>
              </div>
            )}
            <table className="w-full border-collapse text-[12px]">
              <thead>
                <tr className="border-b border-slate-100 text-[10px] uppercase tracking-wide text-slate-500">
                  <th className="px-2 py-1.5 text-right font-semibold">#</th>
                  <th className="px-2 py-1.5 text-left font-semibold">Sản phẩm</th>
                  <th className="px-2 py-1.5 text-left font-semibold">Nhóm sản phẩm</th>
                  <th className="px-2 py-1.5 text-right font-semibold">Đơn giá</th>
                  <th className="px-2 py-1.5 text-right font-semibold">SL thầu</th>
                  {fyList.map((fy) => (
                    <th key={fy.fy} className="whitespace-nowrap px-2 py-1.5 text-right font-semibold">
                      Bán {fy.label}
                    </th>
                  ))}
                  <th className="px-2 py-1.5 text-right font-semibold">Đã bán</th>
                  <th className="px-2 py-1.5 text-right font-semibold">Còn lại</th>
                  <th className="px-2 py-1.5 pr-3 text-left font-semibold">Tiến độ</th>
                </tr>
              </thead>
              <tbody>
                {items.map((it, i) => {
                  const implant = isImplant(it);
                  return (
                  <tr
                    key={it.id ?? i}
                    className={`align-top ${implant ? "bg-amber-50/60" : i % 2 ? "bg-slate-50/50" : "bg-white"}`}
                  >
                    <td className="px-2 py-1.5 text-right tabular-nums text-slate-400">{i + 1}</td>
                    <td className="max-w-80 px-2 py-1.5">
                      <div className="line-clamp-1 text-slate-800" title={it.ten_hang_hoa ?? ""}>
                        {it.ten_hang_hoa || "—"}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        {it.ma_chung || "—"} · {it.ma_ncc || "—"}
                      </div>
                    </td>
                    <td className="px-2 py-1.5">{implant ? <ImplantBadge /> : <NhomBadge name={it.nhom_sp} />}</td>
                    <td className={`${num} whitespace-nowrap text-slate-600`}>{fmtMoney(it.don_gia)}</td>
                    <td className={`${num} text-slate-700`}>{fmtInt(it.so_luong_hd ?? 0)}</td>
                    {fyList.map((fy) => {
                      const v = it.fy_sold?.[`fy${fy.fy % 100}`] ?? 0;
                      return (
                        <td key={fy.fy} className={`${num} ${v > 0 ? "text-slate-700" : "text-slate-300"}`}>
                          {implant ? unknown : fmtInt(v)}
                        </td>
                      );
                    })}
                    <td className={`${num} text-slate-700`}>{implant ? unknown : fmtInt(it.so_luong_da_ban ?? 0)}</td>
                    <td className={`${num} font-semibold text-slate-800`}>
                      {implant ? unknown : it.is_bv_tu ? "—" : fmtInt(it.so_luong_con_lai ?? 0)}
                    </td>
                    <td className="px-2 py-1.5 pr-3">
                      {implant ? (
                        <span className="text-[11px] text-amber-800" title={IMPLANT_HINT}>
                          Không xác định
                        </span>
                      ) : it.is_bv_tu ? (
                        <span className="text-slate-400">—</span>
                      ) : (
                        <UsageBar item={it} />
                      )}
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
            <div className="border-t border-slate-100 px-3 py-1.5 text-[11px] text-slate-400">{items.length} sản phẩm</div>
          </div>
        )}
      </td>
    </tr>
  );
}

function ExportButton({ payload }: { payload: Record<string, string> }) {
  const [busy, setBusy] = useState(false);

  async function run() {
    setBusy(true);
    try {
      const res = await api<{ rows: ExportRow[]; fy_list?: ExportFy[] }>("export-contracts", payload, "contract");
      if (!res.rows?.length) alert("Không có dữ liệu để xuất");
      else await downloadContractsXlsx(res.rows, res.fy_list ?? []);
    } catch (err) {
      alert(`Lỗi xuất Excel: ${errorMessage(err)}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <button
      type="button"
      onClick={run}
      disabled={busy}
      className="flex items-center gap-1.5 whitespace-nowrap rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-[13px] text-slate-700 hover:border-slate-300 disabled:cursor-not-allowed disabled:opacity-60"
    >
      <Download size={14} />
      {busy ? "Đang xuất…" : "Xuất Excel"}
    </button>
  );
}
