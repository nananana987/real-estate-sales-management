import React, { useMemo } from 'react';
import {
  CheckCircle2,
  AlertTriangle,
  Building2,
  Link2,
  Sparkles,
  CopyCheck,
  UserPlus,
  Calculator,
  RotateCcw,
} from 'lucide-react';
import { Property, CompanyInfo, RegisteredPayee } from '../types';
import {
  ParsedLedgerRow,
  LedgerNewPropertyGroup,
  LedgerEntryKind,
  getEffectiveProrateBasis,
} from '../utils/ledgerCsvHelper';
import { formatCurrency, prorateFixedAssetTaxByPrice } from '../utils/calculations';

interface LedgerCsvImportPanelProps {
  rows: ParsedLedgerRow[];
  newGroups: LedgerNewPropertyGroup[];
  skippedRowsCount: number;
  detectedAccountHeaders: string[];
  existingProperties: Property[];
  companyInfo?: CompanyInfo;
  onSaveCompanyInfo?: (company: CompanyInfo) => void;
  onUpdateRow: (rowId: string, patch: Partial<ParsedLedgerRow>) => void;
  onBulkApplyTargetByAddress: (
    coreAddress: string,
    targetMode: 'existing' | 'new',
    targetPropertyId: string,
    newGroupKey: string
  ) => void;
  onUpdateNewGroupLocation: (groupKey: string, location: string) => void;
  onSwitchGroupToExistingProperty: (groupKey: string, propertyId: string) => void;
  onToggleAllRows: (enabled: boolean) => void;
}

const STANDARD_COST_TYPES = [
  '登記費用',
  '仲介手数料',
  '紹介料',
  '造成費用',
  '解体費用',
  '測量費用',
  '印紙税',
  '水道加入金・分担金',
  '設計・地盤調査費用',
  '修繕・リフォーム費用',
  'その他',
];

const ENTRY_KIND_LABELS: Record<LedgerEntryKind, string> = {
  purchase_land: '土地仕入本体',
  purchase_building: '建物仕入本体(税込)',
  fixed_asset_tax_land: '固都税精算金(土地)',
  fixed_asset_tax_building: '固都税精算金(建物)',
  fixed_asset_tax_prorate: '固都税精算金(契約金額按分)',
  incidental_cost: '仕入付随費用',
  skip: '取込対象外(スキップ)',
};

export const LedgerCsvImportPanel: React.FC<LedgerCsvImportPanelProps> = ({
  rows,
  newGroups,
  skippedRowsCount,
  detectedAccountHeaders,
  existingProperties,
  companyInfo,
  onSaveCompanyInfo,
  onUpdateRow,
  onBulkApplyTargetByAddress,
  onUpdateNewGroupLocation,
  onSwitchGroupToExistingProperty,
  onToggleAllRows,
}) => {
  const registeredPayees: RegisteredPayee[] = companyInfo?.registeredPayees || [];

  const historicalPayees = useMemo(() => {
    return Array.from(
      new Set(
        existingProperties
          .flatMap(p => [
            p.sellerName || '',
            ...(p.purchases || []).map(pr => pr.sellerName || ''),
            ...(p.incidentalCosts || []).map(c => c.payee || ''),
          ])
          .map(s => s.trim())
          .filter(Boolean)
      )
    );
  }, [existingProperties]);

  // 統計
  const stats = useMemo(() => {
    const active = rows.filter(r => r.enabled && r.entryKind !== 'skip' && r.amount !== 0);
    const newGroupKeysUsed = new Set(
      active.filter(r => r.targetMode === 'new').map(r => r.newGroupKey)
    );
    const existingPropIdsUsed = new Set(
      active.filter(r => r.targetMode === 'existing' && r.targetPropertyId).map(r => r.targetPropertyId)
    );
    const purchaseTotal = active
      .filter(r => r.entryKind !== 'incidental_cost')
      .reduce((sum, r) => sum + r.amount, 0);
    const incidentalTotal = active
      .filter(r => r.entryKind === 'incidental_cost')
      .reduce((sum, r) => sum + r.amount, 0);

    return {
      activeCount: active.length,
      newGroupsCount: newGroupKeysUsed.size,
      existingPropsCount: existingPropIdsUsed.size,
      purchaseTotal,
      incidentalTotal,
      usedNewGroupKeys: newGroupKeysUsed,
    };
  }, [rows]);

  // 同じコア住所を持つ行数カウント
  const coreAddressCountMap = useMemo(() => {
    const map = new Map<string, number>();
    rows.forEach(r => {
      if (r.coreAddress) {
        map.set(r.coreAddress, (map.get(r.coreAddress) || 0) + 1);
      }
    });
    return map;
  }, [rows]);

  const handleQuickRegisterPayee = (payeeName: string, defaultCostType?: string) => {
    const trimmed = payeeName.trim();
    if (!trimmed || !companyInfo || !onSaveCompanyInfo) return;
    if (registeredPayees.some(rp => rp.name === trimmed)) return;
    onSaveCompanyInfo({
      ...companyInfo,
      registeredPayees: [
        ...registeredPayees,
        {
          id: 'payee-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
          name: trimmed,
          defaultCostType: defaultCostType || undefined,
        },
      ],
    });
  };

  const activeNewGroups = newGroups.filter(g => stats.usedNewGroupKeys.has(g.groupKey));

  return (
    <div className="bg-white rounded-lg border border-slate-200 shadow-2xs overflow-hidden">
      {/* 共通 datalist (費用区分 & 支払先マスタ/履歴) */}
      <datalist id="ledger-cost-type-list">
        {STANDARD_COST_TYPES.map(t => (
          <option key={t} value={t} />
        ))}
      </datalist>
      <datalist id="ledger-payee-master-list">
        {registeredPayees.map(rp => (
          <option
            key={rp.id}
            value={rp.name}
            label={rp.defaultCostType ? `${rp.name} (${rp.defaultCostType})` : rp.name}
          />
        ))}
        {historicalPayees
          .filter(hp => !registeredPayees.some(rp => rp.name === hp))
          .map(hp => (
            <option key={hp} value={hp} />
          ))}
      </datalist>

      {/* サマリーバー */}
      <div className="px-4 py-2.5 bg-indigo-50/80 border-b border-indigo-200 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-bold text-indigo-950 flex items-center space-x-1">
            <Sparkles className="w-3.5 h-3.5 text-indigo-600" />
            <span>元帳CSV解析結果 ({rows.length}取引)</span>
          </span>
          {detectedAccountHeaders.length > 0 && (
            <span className="px-2 py-0.5 rounded bg-white border border-indigo-200 text-[10px] font-bold text-indigo-800">
              科目: {detectedAccountHeaders.join(' / ')}
            </span>
          )}
          <span className="inline-flex items-center space-x-1 px-2 py-0.5 rounded text-[11px] font-bold bg-emerald-100 text-emerald-800">
            <CheckCircle2 className="w-3.5 h-3.5" />
            <span>取込対象: {stats.activeCount}件</span>
          </span>
          {stats.newGroupsCount > 0 && (
            <span className="px-2 py-0.5 rounded text-[11px] font-bold bg-blue-100 text-blue-800">
              新規物件作成: {stats.newGroupsCount}件
            </span>
          )}
          {stats.existingPropsCount > 0 && (
            <span className="px-2 py-0.5 rounded text-[11px] font-bold bg-purple-100 text-purple-800">
              既存物件へ追加: {stats.existingPropsCount}物件
            </span>
          )}
          {skippedRowsCount > 0 && (
            <span className="text-[10px] text-slate-500">
              (見出し・集計行 {skippedRowsCount}行を自動除外)
            </span>
          )}
        </div>

        <div className="flex items-center space-x-3 text-[11px]">
          <div className="flex items-center space-x-2 font-mono">
            <span className="text-slate-600">
              仕入・固都税:{' '}
              <strong className="text-slate-900">{formatCurrency(stats.purchaseTotal)}</strong>
            </span>
            <span className="text-slate-300">|</span>
            <span className="text-slate-600">
              付随費用:{' '}
              <strong className="text-amber-800">{formatCurrency(stats.incidentalTotal)}</strong>
            </span>
          </div>
          <div className="flex items-center space-x-1">
            <button
              type="button"
              onClick={() => onToggleAllRows(true)}
              className="px-2 py-0.5 bg-white hover:bg-slate-100 border border-slate-300 rounded text-[10px] font-bold text-slate-700 cursor-pointer"
            >
              全選択
            </button>
            <button
              type="button"
              onClick={() => onToggleAllRows(false)}
              className="px-2 py-0.5 bg-white hover:bg-slate-100 border border-slate-300 rounded text-[10px] font-bold text-slate-700 cursor-pointer"
            >
              全解除
            </button>
          </div>
        </div>
      </div>

      {/* 新規作成される物件の所在地（地番追記）・既存切替パネル */}
      {activeNewGroups.length > 0 && (
        <div className="px-4 py-2.5 bg-blue-50/50 border-b border-blue-200 space-y-2">
          <div className="flex items-center justify-between">
            <div className="text-[11px] font-bold text-blue-950 flex items-center space-x-1.5">
              <Building2 className="w-3.5 h-3.5 text-blue-600" />
              <span>
                新規物件として作成されるグループ ({activeNewGroups.length}件)
                <span className="ml-2 font-normal text-blue-700">
                  ※同じ住所の明細は1つの物件に自動統合されます。地番が分かる場合はここで追記できます。
                </span>
              </span>
            </div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            {activeNewGroups.map(group => {
              const gRows = rows.filter(
                r => r.enabled && r.entryKind !== 'skip' && r.targetMode === 'new' && r.newGroupKey === group.groupKey
              );
              const gTotal = gRows.reduce((s, r) => s + r.amount, 0);
              return (
                <div
                  key={group.groupKey}
                  className="bg-white border border-blue-200 rounded-md p-2 flex flex-col gap-1.5 shadow-2xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center space-x-1.5">
                      <span className="px-1.5 py-0.5 rounded bg-blue-600 text-white font-mono text-[10px] font-bold">
                        新規 [{group.codePreview}]
                      </span>
                      <span className="text-[10px] text-slate-500 font-semibold">
                        {gRows.length}明細 / 計 {formatCurrency(gTotal)}
                      </span>
                    </div>
                    {existingProperties.length > 0 && (
                      <select
                        value=""
                        onChange={e => {
                          if (e.target.value) {
                            onSwitchGroupToExistingProperty(group.groupKey, e.target.value);
                          }
                        }}
                        className="text-[10px] px-1.5 py-0.5 border border-slate-300 rounded bg-slate-50 text-slate-700 max-w-[190px]"
                        title="このグループの全明細を既存物件にまとめて紐付け変更"
                      >
                        <option value="">既存物件へまとめて切替...</option>
                        {existingProperties.map(ep => (
                          <option key={ep.id} value={ep.id}>
                            [{ep.code}] {ep.location}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                  <div className="flex items-center space-x-1.5">
                    <label className="text-[10px] font-bold text-slate-600 shrink-0">
                      登録所在地:
                    </label>
                    <input
                      type="text"
                      value={group.location}
                      onChange={e => onUpdateNewGroupLocation(group.groupKey, e.target.value)}
                      placeholder="例: 静岡県駿東郡長泉町中土狩123-4"
                      className="flex-1 px-2 py-1 text-xs font-bold text-slate-900 bg-blue-50/30 border border-blue-300 rounded focus:outline-hidden focus:ring-1 focus:ring-blue-500"
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 明細カードリスト（各行で物件・区分・支払先・内容を候補から選択可能） */}
      <div className="max-h-[450px] overflow-y-auto divide-y divide-slate-200 bg-slate-50/40">
        {rows.map(row => {
          const isSkipped = !row.enabled || row.entryKind === 'skip';
          const sameAddrCount = row.coreAddress ? coreAddressCountMap.get(row.coreAddress) || 0 : 0;
          const hasMultiplePropMatches =
            row.propertyCandidates.filter(c => c.score >= 78).length >= 2;
          const isPayeeRegistered = registeredPayees.some(
            rp => rp.name === (row.payee || '').trim()
          );

          // 対象物件セレクトの値 ("existing:<id>" or "new:<groupKey>")
          const selectTargetValue =
            row.targetMode === 'existing' && row.targetPropertyId
              ? `existing:${row.targetPropertyId}`
              : `new:${row.newGroupKey}`;

          const currentGroup = newGroups.find(g => g.groupKey === row.newGroupKey);

          return (
            <div
              key={row.id}
              className={`p-3 transition-colors ${
                isSkipped
                  ? 'bg-slate-100/70 opacity-60'
                  : hasMultiplePropMatches
                  ? 'bg-amber-50/30 hover:bg-amber-50/50'
                  : 'bg-white hover:bg-slate-50/70'
              }`}
            >
              {/* 上段: チェックボックス・日付・元帳摘要原文・金額 */}
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 mb-2 border-b border-slate-100">
                <div className="flex items-center space-x-2 min-w-0 flex-1">
                  <input
                    type="checkbox"
                    checked={row.enabled && row.entryKind !== 'skip'}
                    onChange={e =>
                      onUpdateRow(row.id, {
                        enabled: e.target.checked,
                        entryKind:
                          e.target.checked && row.entryKind === 'skip'
                            ? 'incidental_cost'
                            : row.entryKind,
                      })
                    }
                    className="w-4 h-4 rounded border-slate-300 text-indigo-600 cursor-pointer shrink-0"
                  />
                  <span className="text-[10px] font-mono text-slate-400 shrink-0">
                    行{row.rowIndex}
                  </span>
                  <input
                    type="date"
                    value={row.date}
                    onChange={e => onUpdateRow(row.id, { date: e.target.value })}
                    className="px-1.5 py-0.5 text-[11px] font-mono bg-slate-50 border border-slate-200 rounded text-slate-800 shrink-0"
                    title={`元帳日付: ${row.rawDate}`}
                  />
                  {row.counterAccountName && (
                    <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 border border-slate-200 text-[10px] font-medium shrink-0">
                      {row.counterAccountName}
                    </span>
                  )}
                  <div
                    className="text-xs font-medium text-slate-800 bg-slate-100/80 px-2 py-0.5 rounded border border-slate-200/80 truncate"
                    title={row.rawSummary}
                  >
                    <span className="text-[10px] text-slate-400 mr-1">摘要:</span>
                    {row.rawSummary}
                  </div>
                </div>

                <div className="flex items-center space-x-2 shrink-0">
                  {row.taxRate ? (
                    <span className="px-1.5 py-0.5 rounded bg-sky-50 text-sky-700 border border-sky-200 text-[10px] font-mono font-bold">
                      税 {row.taxRate}
                    </span>
                  ) : (
                    <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-500 border border-slate-200 text-[10px]">
                      非課税/対象外
                    </span>
                  )}
                  <span
                    className={`font-mono text-sm font-bold ${
                      row.amount < 0 ? 'text-rose-600' : 'text-slate-900'
                    }`}
                  >
                    {formatCurrency(row.amount)}
                  </span>
                </div>
              </div>

              {/* 警告表示（複数候補あり・貸方マイナス等） */}
              {row.warnings.length > 0 && !isSkipped && (
                <div className="mb-2 flex flex-wrap gap-1.5">
                  {row.warnings.map((w, idx) => (
                    <span
                      key={idx}
                      className="inline-flex items-center space-x-1 px-2 py-0.5 rounded bg-amber-50 border border-amber-200 text-[10px] font-semibold text-amber-800"
                    >
                      <AlertTriangle className="w-3 h-3 shrink-0" />
                      <span>{w}</span>
                    </span>
                  ))}
                </div>
              )}

              {/* 下段: 4カラムの候補選択 & 編集コントロール */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-2.5 text-xs">
                {/* 1. 対象物件（住所候補から選択） */}
                <div className="lg:col-span-4 space-y-1">
                  <div className="flex items-center justify-between gap-1">
                    <label className="text-[10px] font-bold text-slate-600 flex items-center space-x-1">
                      <Link2 className="w-3 h-3 text-blue-600" />
                      <span>対象物件 (地番候補から選択)</span>
                    </label>
                    {row.extractedAddress && (
                      <span
                        className="text-[10px] text-blue-700 bg-blue-50 px-1.5 py-0.5 rounded border border-blue-200 truncate max-w-[145px]"
                        title={`摘要から抽出した住所: ${row.extractedAddress}`}
                      >
                        抽出: {row.extractedAddress}
                      </span>
                    )}
                  </div>

                  <select
                    value={selectTargetValue}
                    onChange={e => {
                      const val = e.target.value;
                      if (val.startsWith('existing:')) {
                        onUpdateRow(row.id, {
                          targetMode: 'existing',
                          targetPropertyId: val.slice('existing:'.length),
                        });
                      } else if (val.startsWith('new:')) {
                        onUpdateRow(row.id, {
                          targetMode: 'new',
                          newGroupKey: val.slice('new:'.length),
                        });
                      }
                    }}
                    disabled={isSkipped}
                    className={`w-full px-2 py-1 text-xs font-bold rounded border focus:outline-hidden focus:ring-1 focus:ring-blue-500 ${
                      row.targetMode === 'existing'
                        ? 'bg-emerald-50/50 border-emerald-300 text-emerald-950'
                        : 'bg-blue-50/50 border-blue-300 text-blue-950'
                    }`}
                  >
                    {row.propertyCandidates.length > 0 && (
                      <optgroup label="★ 住所一致した登録済み物件候補（地番を選択）">
                        {row.propertyCandidates.map(cand => (
                          <option key={`cand-${cand.propertyId}`} value={`existing:${cand.propertyId}`}>
                            [{cand.code}] {cand.location} ({cand.matchReason})
                          </option>
                        ))}
                      </optgroup>
                    )}
                    <optgroup label="＋ 新規物件として登録">
                      {newGroups.map(g => (
                        <option key={`grp-${g.groupKey}`} value={`new:${g.groupKey}`}>
                          ＋新規物件 [{g.codePreview}]: {g.location}
                        </option>
                      ))}
                    </optgroup>
                    {existingProperties.filter(
                      ep => !row.propertyCandidates.some(c => c.propertyId === ep.id)
                    ).length > 0 && (
                      <optgroup label="その他の登録済み物件">
                        {existingProperties
                          .filter(ep => !row.propertyCandidates.some(c => c.propertyId === ep.id))
                          .map(ep => (
                            <option key={`other-${ep.id}`} value={`existing:${ep.id}`}>
                              [{ep.code}] {ep.location}
                            </option>
                          ))}
                      </optgroup>
                    )}
                  </select>

                  {/* 物件候補のワンクリックチップ */}
                  <div className="flex flex-wrap items-center gap-1 pt-0.5">
                    {row.propertyCandidates.slice(0, 4).map(cand => {
                      const isSelected =
                        row.targetMode === 'existing' && row.targetPropertyId === cand.propertyId;
                      return (
                        <button
                          key={cand.propertyId}
                          type="button"
                          disabled={isSkipped}
                          onClick={() =>
                            onUpdateRow(row.id, {
                              targetMode: 'existing',
                              targetPropertyId: cand.propertyId,
                            })
                          }
                          className={`text-[10px] px-1.5 py-0.5 rounded border transition-colors cursor-pointer max-w-full truncate ${
                            isSelected
                              ? 'bg-emerald-600 text-white border-emerald-600 font-bold'
                              : 'bg-white text-slate-700 border-slate-300 hover:bg-emerald-50 hover:border-emerald-300'
                          }`}
                          title={`[${cand.code}] ${cand.location} (${cand.matchReason})`}
                        >
                          [{cand.code}] {cand.location}
                        </button>
                      );
                    })}
                    {currentGroup && (
                      <button
                        type="button"
                        disabled={isSkipped}
                        onClick={() =>
                          onUpdateRow(row.id, {
                            targetMode: 'new',
                            newGroupKey: currentGroup.groupKey,
                          })
                        }
                        className={`text-[10px] px-1.5 py-0.5 rounded border transition-colors cursor-pointer ${
                          row.targetMode === 'new'
                            ? 'bg-blue-600 text-white border-blue-600 font-bold'
                            : 'bg-white text-blue-700 border-blue-200 hover:bg-blue-50'
                        }`}
                      >
                        ＋新規: {currentGroup.location}
                      </button>
                    )}
                    {sameAddrCount >= 2 && row.coreAddress && !isSkipped && (
                      <button
                        type="button"
                        onClick={() =>
                          onBulkApplyTargetByAddress(
                            row.coreAddress,
                            row.targetMode,
                            row.targetPropertyId,
                            row.newGroupKey
                          )
                        }
                        className="inline-flex items-center space-x-0.5 text-[10px] px-1.5 py-0.5 rounded bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200 font-bold cursor-pointer"
                        title={`同じ住所「${row.coreAddress}」の他${sameAddrCount - 1}行にもこの対象物件を一括反映`}
                      >
                        <CopyCheck className="w-3 h-3" />
                        <span>同住所(計{sameAddrCount}行)へ一括適用</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* 2. 登録区分 & 費用科目 */}
                <div className="lg:col-span-3 space-y-1">
                  <label className="block text-[10px] font-bold text-slate-600">
                    登録区分 / 費用科目
                  </label>
                  <select
                    value={row.entryKind}
                    onChange={e => {
                      const nextKind = e.target.value as LedgerEntryKind;
                      onUpdateRow(row.id, {
                        entryKind: nextKind,
                        enabled: nextKind !== 'skip',
                      });
                    }}
                    className={`w-full px-2 py-1 text-xs font-bold rounded border focus:outline-hidden focus:ring-1 focus:ring-blue-500 ${
                      row.entryKind === 'incidental_cost'
                        ? 'bg-amber-50/70 border-amber-300 text-amber-900'
                        : row.entryKind === 'fixed_asset_tax_prorate'
                        ? 'bg-indigo-50/80 border-indigo-300 text-indigo-900'
                        : row.entryKind === 'skip'
                        ? 'bg-slate-100 border-slate-300 text-slate-500'
                        : 'bg-blue-50/60 border-blue-300 text-blue-900'
                    }`}
                  >
                    {(Object.keys(ENTRY_KIND_LABELS) as LedgerEntryKind[]).map(k => (
                      <option key={k} value={k}>
                        {ENTRY_KIND_LABELS[k]}
                      </option>
                    ))}
                  </select>

                  {(row.entryKind === 'fixed_asset_tax_land' ||
                    row.entryKind === 'fixed_asset_tax_building') &&
                    !isSkipped && (
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateRow(row.id, { entryKind: 'fixed_asset_tax_prorate' })
                        }
                        className="inline-flex items-center space-x-1 text-[10px] px-2 py-0.5 rounded bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200 font-bold cursor-pointer transition-colors"
                      >
                        <Calculator className="w-3 h-3" />
                        <span>土地・建物の契約金額で按分する</span>
                      </button>
                    )}

                  {row.entryKind === 'incidental_cost' && (
                    <div className="space-y-1 pt-0.5">
                      <input
                        type="text"
                        list="ledger-cost-type-list"
                        value={row.costType}
                        onChange={e => onUpdateRow(row.id, { costType: e.target.value })}
                        disabled={isSkipped}
                        placeholder="費用の種類 (例: 登記費用)"
                        className="w-full px-2 py-1 text-xs bg-white border border-amber-300 rounded focus:outline-hidden focus:ring-1 focus:ring-amber-500 font-semibold"
                      />
                      <div className="flex flex-wrap gap-1">
                        {Array.from(
                          new Set([
                            ...row.costTypeCandidates,
                            '登記費用',
                            '仲介手数料',
                            '紹介料',
                            '測量費用',
                            '造成費用',
                            '解体費用',
                          ])
                        )
                          .slice(0, 6)
                          .map(ct => (
                            <button
                              key={ct}
                              type="button"
                              disabled={isSkipped}
                              onClick={() => onUpdateRow(row.id, { costType: ct })}
                              className={`text-[10px] px-1.5 py-0.5 rounded border cursor-pointer transition-colors ${
                                row.costType === ct
                                  ? 'bg-amber-600 text-white border-amber-600 font-bold'
                                  : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-amber-50'
                              }`}
                            >
                              {ct}
                            </button>
                          ))}
                      </div>
                    </div>
                  )}
                </div>

                {/* 3. 支払先 / 売主（候補から選択・手入力可） */}
                <div className="lg:col-span-3 space-y-1">
                  <div className="flex items-center justify-between gap-1">
                    <label className="text-[10px] font-bold text-slate-600">
                      {row.entryKind === 'incidental_cost' ? '支払先 (相手先)' : '仕入先 (売主)'}
                    </label>
                    {row.entryKind === 'incidental_cost' &&
                      row.payee.trim() &&
                      !isPayeeRegistered &&
                      onSaveCompanyInfo &&
                      !isSkipped && (
                        <button
                          type="button"
                          onClick={() => handleQuickRegisterPayee(row.payee, row.costType)}
                          className="inline-flex items-center space-x-0.5 text-[9px] px-1.5 py-0.5 rounded bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-300 font-bold cursor-pointer"
                          title="よく使う相手先マスタに登録します"
                        >
                          <UserPlus className="w-2.5 h-2.5" />
                          <span>マスタ登録</span>
                        </button>
                      )}
                  </div>
                  <input
                    type="text"
                    list="ledger-payee-master-list"
                    value={row.payee}
                    onChange={e => onUpdateRow(row.id, { payee: e.target.value })}
                    disabled={isSkipped}
                    placeholder="支払先・売主を入力または下から選択"
                    className="w-full px-2 py-1 text-xs bg-white border border-slate-300 rounded focus:outline-hidden focus:ring-1 focus:ring-blue-500 font-medium"
                  />
                  {/* 支払先候補チップ */}
                  {row.payeeCandidates.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1 pt-0.5">
                      <span className="text-[9px] text-slate-400">候補:</span>
                      {row.payeeCandidates.slice(0, 5).map(cand => {
                        const isSelected = row.payee === cand.value;
                        return (
                          <button
                            key={cand.value}
                            type="button"
                            disabled={isSkipped}
                            onClick={() => {
                              const patch: Partial<ParsedLedgerRow> = { payee: cand.value };
                              if (
                                cand.defaultCostType &&
                                row.entryKind === 'incidental_cost'
                              ) {
                                patch.costType = cand.defaultCostType;
                              }
                              onUpdateRow(row.id, patch);
                            }}
                            className={`text-[10px] px-1.5 py-0.5 rounded border cursor-pointer transition-colors max-w-full truncate ${
                              isSelected
                                ? 'bg-indigo-600 text-white border-indigo-600 font-bold'
                                : cand.source === 'registered'
                                ? 'bg-indigo-50 text-indigo-800 border-indigo-200 hover:bg-indigo-100 font-semibold'
                                : cand.source === 'history'
                                ? 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100'
                                : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                            }`}
                            title={
                              cand.source === 'registered'
                                ? '登録済み相手先マスタに一致'
                                : cand.source === 'history'
                                ? '過去の入力履歴に一致'
                                : '摘要から抽出された候補'
                            }
                          >
                            {cand.source === 'registered' && '★'}
                            {cand.value}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* 4. 内容・備考メモ（候補から選択・手入力可） */}
                <div className="lg:col-span-2 space-y-1">
                  <label className="block text-[10px] font-bold text-slate-600">
                    内容・備考メモ
                  </label>
                  <input
                    type="text"
                    value={row.memo}
                    onChange={e => onUpdateRow(row.id, { memo: e.target.value })}
                    disabled={isSkipped}
                    placeholder="内容・メモ"
                    className="w-full px-2 py-1 text-xs bg-white border border-slate-300 rounded focus:outline-hidden focus:ring-1 focus:ring-blue-500"
                  />
                  {/* 内容候補チップ */}
                  {row.contentCandidates.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1 pt-0.5">
                      <span className="text-[9px] text-slate-400">候補:</span>
                      {row.contentCandidates.slice(0, 5).map(cand => {
                        const isIncluded =
                          row.memo === cand.value ||
                          row.memo.split(/\s*\/\s*/).includes(cand.value);
                        return (
                          <button
                            key={cand.value}
                            type="button"
                            disabled={isSkipped}
                            onClick={() => {
                              // クリックで選択/解除（複数内容の組み合わせも簡単）
                              const parts = row.memo
                                ? row.memo.split(/\s*\/\s*/).filter(Boolean)
                                : [];
                              const nextParts = parts.includes(cand.value)
                                ? parts.filter(p => p !== cand.value)
                                : [...parts, cand.value];
                              const patch: Partial<ParsedLedgerRow> = {
                                memo: nextParts.join(' / '),
                              };
                              if (
                                !parts.includes(cand.value) &&
                                cand.costType &&
                                row.entryKind === 'incidental_cost'
                              ) {
                                patch.costType = cand.costType;
                              }
                              onUpdateRow(row.id, patch);
                            }}
                            className={`text-[10px] px-1.5 py-0.5 rounded border cursor-pointer transition-colors ${
                              isIncluded
                                ? 'bg-slate-800 text-white border-slate-800 font-bold'
                                : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                            }`}
                            title="クリックで内容メモに追加/解除"
                          >
                            {isIncluded ? '✓ ' : '+ '}
                            {cand.value}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              {/* 固定資産税精算金の土地・建物契約金額按分パネル */}
              {row.entryKind === 'fixed_asset_tax_prorate' && !isSkipped && (() => {
                const basis = getEffectiveProrateBasis(row, rows, existingProperties);
                const hasBase = basis.landBase + basis.buildingBase > 0;
                const result = prorateFixedAssetTaxByPrice(
                  row.amount,
                  basis.landBase,
                  basis.buildingBase
                );
                return (
                  <div className="mt-2.5 p-2.5 rounded-md bg-indigo-50/70 border border-indigo-200 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center space-x-1.5 text-[11px] font-bold text-indigo-950">
                        <Calculator className="w-3.5 h-3.5 text-indigo-600" />
                        <span>固定資産税精算金 契約金額按分</span>
                        <span className="px-1.5 py-0.5 rounded bg-white border border-indigo-200 text-[10px] font-semibold text-indigo-700">
                          {basis.sourceLabel}
                        </span>
                      </div>
                      {basis.isManualOverride && (
                        <button
                          type="button"
                          onClick={() =>
                            onUpdateRow(row.id, {
                              prorateLandBase: undefined,
                              prorateBuildingBase: undefined,
                            })
                          }
                          className="inline-flex items-center space-x-1 text-[10px] px-2 py-0.5 rounded bg-white hover:bg-indigo-100 text-indigo-700 border border-indigo-200 font-bold cursor-pointer"
                        >
                          <RotateCcw className="w-2.5 h-2.5" />
                          <span>自動取得に戻す</span>
                        </button>
                      )}
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-12 gap-2 items-center">
                      <div className="md:col-span-3">
                        <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
                          土地契約金額 (円)
                        </label>
                        <input
                          type="number"
                          value={basis.landBase || ''}
                          onChange={e =>
                            onUpdateRow(row.id, {
                              prorateLandBase: e.target.value === '' ? 0 : Math.max(0, Number(e.target.value) || 0),
                              prorateBuildingBase:
                                row.prorateBuildingBase !== undefined
                                  ? row.prorateBuildingBase
                                  : basis.buildingBase,
                            })
                          }
                          placeholder="例: 20000000"
                          className="w-full px-2 py-1 text-xs font-mono bg-white border border-indigo-300 rounded focus:outline-hidden focus:ring-1 focus:ring-indigo-500"
                        />
                      </div>
                      <div className="md:col-span-3">
                        <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
                          建物契約金額 (円・税込)
                        </label>
                        <input
                          type="number"
                          value={basis.buildingBase || ''}
                          onChange={e =>
                            onUpdateRow(row.id, {
                              prorateLandBase:
                                row.prorateLandBase !== undefined
                                  ? row.prorateLandBase
                                  : basis.landBase,
                              prorateBuildingBase:
                                e.target.value === '' ? 0 : Math.max(0, Number(e.target.value) || 0),
                            })
                          }
                          placeholder="例: 10000000"
                          className="w-full px-2 py-1 text-xs font-mono bg-white border border-indigo-300 rounded focus:outline-hidden focus:ring-1 focus:ring-indigo-500"
                        />
                      </div>

                      <div className="md:col-span-6 flex flex-wrap items-center gap-2 pt-3 md:pt-0">
                        {hasBase ? (
                          <>
                            <div className="flex-1 min-w-[130px] bg-white px-2.5 py-1.5 rounded border border-blue-200">
                              <div className="text-[10px] text-slate-500 font-semibold flex items-center justify-between">
                                <span>土地分 (非課税)</span>
                                <span className="font-mono text-blue-700">
                                  {(result.landRatio * 100).toFixed(1)}%
                                </span>
                              </div>
                              <div className="font-mono text-xs font-bold text-slate-900">
                                {formatCurrency(result.landTax)}
                              </div>
                            </div>
                            <div className="flex-1 min-w-[130px] bg-white px-2.5 py-1.5 rounded border border-emerald-200">
                              <div className="text-[10px] text-slate-500 font-semibold flex items-center justify-between">
                                <span>建物分 (税込)</span>
                                <span className="font-mono text-emerald-700">
                                  {(result.buildingRatio * 100).toFixed(1)}%
                                </span>
                              </div>
                              <div className="font-mono text-xs font-bold text-slate-900">
                                {formatCurrency(result.buildingTax)}
                              </div>
                            </div>
                          </>
                        ) : (
                          <div className="w-full text-[11px] font-semibold text-amber-800 bg-amber-50 border border-amber-200 rounded px-2.5 py-1.5 flex items-center space-x-1.5">
                            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                            <span>
                              土地・建物の契約金額を入力すると按分計算されます（未入力時は全額土地分として登録）
                            </span>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })()}
            </div>
          );
        })}
      </div>
    </div>
  );
};
