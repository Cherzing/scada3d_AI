import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Box, Boxes, Clock3, Copy, Layers3, MapPin, Package, RefreshCw, RotateCcw } from 'lucide-react';
import { api } from '@/lib/api';
import { useAppStore } from '@/lib/store';
import { useCopy } from '@/lib/hooks';
import type { LocationDetail, LocationMaterial, LocationPallet } from '@shared/protocol';

/** WCS 时间串（"2026-11-26 10:39:54"，站点本地时间）→ "2026-11-26 10:39"；ISO 串按浏览器本地时区显示 */
function fmtWcsTime(value: string | null | undefined): string {
  if (!value) return '—';
  const text = String(value);
  if (/^\d{4}-\d{2}-\d{2}T/.test(text)) {
    const d = new Date(text);
    if (!Number.isNaN(d.getTime())) {
      const p = (n: number) => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
    }
  }
  const plain = text.replace('T', ' ').replace(/\.\d+$/, '');
  return plain.length >= 16 ? plain.slice(0, 16) : plain;
}

function statusTone(locStatus: string | null | undefined): 'ok' | 'warn' | 'off' {
  const s = (locStatus ?? '').toUpperCase();
  if (s === 'AVAILABLE') return 'ok';
  if (s === 'LOCKED') return 'warn';
  return 'off';
}

/** 单个托盘 + 物料明细 */
function PalletBlock({ pallet, index }: { pallet: LocationPallet; index: number }) {
  const leTypeLabel = pallet.leType === 'PRODUCT_PALLET' ? '成品托盘' : pallet.leType === 'EMPTY_PALLET' ? '空托盘' : pallet.leType || '未知类型';
  return (
    <div className="loc-pallet">
      <div className="loc-pallet__head">
        <span className="loc-pallet__idx">#{index + 1}</span>
        <b>{pallet.palletCode || '—'}</b>
        <span className={`loc-chip ${pallet.leType === 'EMPTY_PALLET' ? 'is-empty' : 'is-product'}`}>{leTypeLabel}</span>
      </div>
      <div className="loc-pallet__meta">
        <span>
          <Clock3 size={11} /> 入库 {fmtWcsTime(pallet.storageTime)}
        </span>
        <span className="loc-pallet__leid">leId {pallet.leId}</span>
      </div>
      {pallet.materials.length === 0 ? (
        <div className="loc-pallet__empty">该托盘无物料明细{leTypeLabel === '空托盘' ? '（空托盘）' : ''}</div>
      ) : (
        <table className="loc-materials">
          <thead>
            <tr>
              <th>物料</th>
              <th>规格</th>
              <th className="num">数量</th>
            </tr>
          </thead>
          <tbody>
            {pallet.materials.map((m: LocationMaterial, i: number) => (
              <tr key={`${m.materialId ?? m.materialCode ?? 'm'}-${i}`}>
                <td>
                  <b>{m.materialName || m.materialCode || '—'}</b>
                  {m.materialCode && <small>{m.materialCode}</small>}
                </td>
                <td>{m.specifications || '—'}</td>
                <td className="num">
                  {m.qty}
                  {m.uom ? ` ${m.uom}` : ''}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

/**
 * 库位详情面板（右栏，与 DevicePanel 同位置）：
 * 点击三维场景中的货箱 → selectSlot → 本面板按 (rackId,bay,level) 调后端
 * GET /api/locations/slot → WCS getDetailByCoordinate 取真实库位详情。
 */
export function LocationPanel() {
  const selectedSlot = useAppStore((s) => s.selectedSlot);
  const clearSlot = useAppStore((s) => s.clearSlot);
  const clearSelection = useAppStore((s) => s.clearSelection);
  const copy = useCopy();
  const [detail, setDetail] = useState<LocationDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** 0 = 普通查询（走 5s 缓存）；>0 表示点了刷新，跳过缓存 */
  const [tick, setTick] = useState(0);

  const load = useCallback(async () => {
    if (!selectedSlot) return;
    setLoading(true);
    setError(null);
    try {
      const d = await api.locationBySlot(selectedSlot.rackId, selectedSlot.bay, selectedSlot.level, { fresh: tick > 0 });
      setDetail(d);
    } catch (e) {
      setDetail(null);
      setError(e instanceof Error ? e.message : '库位详情加载失败');
    } finally {
      setLoading(false);
    }
  }, [selectedSlot, tick]);

  useEffect(() => {
    setDetail(null);
    void load();
  }, [load, tick]);

  const coordText = useMemo(() => {
    if (!detail) return '';
    return `gang ${detail.gang} · rowNo ${detail.rowNo} · xPos ${detail.xPos} · yPos ${detail.yPos} · depth ${detail.depth}`;
  }, [detail]);

  if (!selectedSlot) return null;
  const slot = selectedSlot;
  const palletCount = detail?.pallets.length ?? 0;
  const materialCount = detail?.pallets.reduce((n, p) => n + p.materials.length, 0) ?? 0;

  return (
    <aside className="right-rail device-panel location-panel" aria-label="库位详情">
      <section className="glass-card device-card">
        <div className="device-topbar">
          <button className="back-link" onClick={() => clearSelection()}>
            <ArrowLeft size={14} /> 返回实时事件
          </button>
          <button className="icon-btn" onClick={() => setTick((v) => v + 1)} title="重新查询该库位（绕过 5s 缓存）" aria-label="刷新库位详情">
            <RefreshCw size={15} />
          </button>
        </div>

        <div className="device-hero">
          <div className="device-hero__icon">
            <Boxes size={18} />
          </div>
          <div className="device-hero__copy">
            <div className="eyebrow">
              库位详情 <i>LOCATION DETAIL · WCS</i>
            </div>
            <h2>{detail?.locCode || `${slot.rackId} / ${slot.bay + 1} 列 / ${slot.level + 1} 层`}</h2>
            <div className="device-id-row">
              {detail?.locId && <code>locId {detail.locId}</code>}
              <span>
                <MapPin size={11} /> 排 {slot.rackId} · 列 {slot.bay + 1} · 层 {slot.level + 1}
              </span>
            </div>
          </div>
          {detail && (
            <span className={`device-status device-status--${statusTone(detail.locStatus) === 'ok' ? 'ok' : statusTone(detail.locStatus) === 'warn' ? 'warning' : 'ack'}`}>
              <span className="device-status__dot" />
              {detail.locStatusLabel || detail.locStatus || '未知状态'}
            </span>
          )}
        </div>

        {loading && !detail && (
          <div className="telemetry-empty" style={{ marginTop: 12 }}>
            <span className="mini-spinner" /> 正在向 WCS 查询库位详情…
          </div>
        )}

        {error && (
          <div className="loc-error" role="alert">
            <b>库位详情查询失败</b>
            <p>{error}</p>
            <div className="loc-error__hint">
              可能原因：① 当前后端进程仍是旧版本（改动后需重启 npm start 才会出现 /api/locations/*）；② WCS 后端未启动（config/visu.yaml baseUrl）；③ 该坐标不是 BIN 库位；④ config/visu.yaml enabled=false。
            </div>
            <button className="btn btn--ghost btn--sm" onClick={() => setTick((v) => v + 1)}>
              <RotateCcw size={13} /> 重试
            </button>
          </div>
        )}

        {detail && (
          <>
            <div className="mini-grid" style={{ marginTop: 12 }}>
              <div className="mini-stat">
                <span className="mini-stat__label">库位状态</span>
                <span className="mini-stat__value" style={{ fontSize: 14 }}>{detail.locStatusLabel || detail.locStatus || '—'}</span>
              </div>
              <div className="mini-stat">
                <span className="mini-stat__label">出入库业务</span>
                <span className="mini-stat__value" style={{ fontSize: 14 }}>{detail.locBusinessStatusLabel || detail.locBusinessStatus || '—'}</span>
              </div>
              <div className="mini-stat">
                <span className="mini-stat__label">托盘数</span>
                <span className="mini-stat__value">{palletCount}</span>
              </div>
              <div className="mini-stat">
                <span className="mini-stat__label">物料行</span>
                <span className="mini-stat__value">{materialCount}</span>
              </div>
            </div>

            <div className="loc-coord">
              <span className="loc-coord__label">WCS 坐标</span>
              <code>{coordText}</code>
            </div>

            <div className="device-section">
              <div className="block-head">
                <span className="eyebrow">
                  托盘与物料 <i>PALLETS &amp; STOCK</i>
                </span>
                <span className="block-head__meta">{palletCount} 托 / {materialCount} 行</span>
              </div>
              {detail.pallets.length === 0 ? (
                <div className="telemetry-empty">
                  该库位当前为空（无托盘）。库位状态 {detail.locStatusLabel || detail.locStatus || '—'}，业务状态 {detail.locBusinessStatusLabel || detail.locBusinessStatus || '—'}。
                </div>
              ) : (
                detail.pallets.map((p, i) => <PalletBlock key={`${p.leId}-${i}`} pallet={p} index={i} />)
              )}
            </div>

            <div className="device-section">
              <div className="block-head">
                <span className="eyebrow">
                  原始字段 <i>RAW</i>
                </span>
                <span className="block-head__meta">WCS 原值透传</span>
              </div>
              <div className="loc-raw">
                <div><span>locType</span><b>{detail.locType || '—'}</b></div>
                <div><span>objectState</span><b>{detail.objectState || '—'}</b></div>
                <div><span>occupied</span><b>{String(detail.occupied)}</b></div>
                <div><span>fetchedAt</span><b>{fmtWcsTime(detail.fetchedAt)}</b></div>
              </div>
            </div>

            <div className="device-actions">
              <button className="btn btn--ghost btn--sm" onClick={() => copy(detail.locCode || detail.locId, '库位编码已复制')}>
                <Copy size={13} /> 复制库位编码
              </button>
              <span className="device-actions__spacer" />
              <span className="device-actions__mode">
                <Package size={12} /> WCS 库位详情
              </span>
            </div>
          </>
        )}
      </section>
    </aside>
  );
}

void Box;
void Layers3;
