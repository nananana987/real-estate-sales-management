import React, { useState, useEffect, useMemo } from 'react';
import {
  Building2,
  TrendingUp,
  Receipt,
  Boxes,
  Percent,
  Plus,
  FileSpreadsheet,
  CheckCircle2,
  Calendar,
  HelpCircle,
  History,
} from 'lucide-react';
import { Property, FiscalYear, CompanyInfo, PropertyStatus } from './types';
import {
  loadProperties,
  loadPropertiesAsync,
  saveProperties,
  loadFiscalYears,
  saveFiscalYears,
  loadSelectedFiscalYearId,
  saveSelectedFiscalYearId,
  loadCompanyInfo,
  saveCompanyInfo,
  resetAllData,
} from './utils/storage';
import {
  calculateAccountingSummary,
  calculatePropertyFinancials,
  formatCurrency,
  isDateInFiscalYear,
  isPropertySoldInPriorPeriod,
} from './utils/calculations';
import { Header } from './components/Header';
import { PropertyFilterBar, StatusFilterOption, PeriodFilterOption, SortOption } from './components/PropertyFilterBar';
import { PropertyTableView } from './components/PropertyTableView';
import { PropertyCardView } from './components/PropertyCardView';
import { PropertyFormModal } from './components/PropertyFormModal';
import { PropertyDetailModal } from './components/PropertyDetailModal';
import { AccountingCheckView } from './components/AccountingCheckView';
import { InventoryReportView } from './components/InventoryReportView';
import { TransactionsView, TransactionsSubTab } from './components/TransactionsView';
import { FiscalYearModal } from './components/FiscalYearModal';
import { CompanyModal } from './components/CompanyModal';
import { CsvImportModal } from './components/CsvImportModal';
import { LocalFileManagerModal } from './components/LocalFileManagerModal';
import { SoldPropertiesView } from './components/SoldPropertiesView';
import { LocalFileNotificationBanner } from './components/LocalFileNotificationBanner';
import { useLocalFileStore } from './utils/useLocalFileStore';
import { AppDataFile } from './types';

export default function App() {
  // State
  const [properties, setProperties] = useState<Property[]>(() => loadProperties());
  const [fiscalYears, setFiscalYears] = useState<FiscalYear[]>(() => loadFiscalYears());
  const [selectedFYId, setSelectedFYId] = useState<string>(() => loadSelectedFiscalYearId());
  const [companyInfo, setCompanyInfo] = useState<CompanyInfo>(() => loadCompanyInfo());
  const [isLocalFileManagerOpen, setIsLocalFileManagerOpen] = useState(false);

  // Hydrate full properties (including large PDF/image attachments) from IndexedDB on startup
  useEffect(() => {
    let mounted = true;
    loadPropertiesAsync().then(idbProps => {
      if (mounted && idbProps && idbProps.length > 0) {
        setProperties(prev => {
          // Only hydrate if IDB has matching or newer attachment data
          return idbProps;
        });
      }
    });
    return () => {
      mounted = false;
    };
  }, []);

  // Callback when data is restored or loaded from PC local file
  const handleDataLoadedFromFile = React.useCallback((data: AppDataFile) => {
    if (data.properties) setProperties(data.properties);
    if (data.fiscalYears) setFiscalYears(data.fiscalYears);
    if (data.companyInfo) setCompanyInfo(data.companyInfo);
    if (data.selectedFiscalYearId) {
      setSelectedFYId(data.selectedFiscalYearId);
    } else if (data.fiscalYears && data.fiscalYears.length > 0) {
      const current = data.fiscalYears.find(y => y.isCurrent) || data.fiscalYears[0];
      setSelectedFYId(current.id);
    }
  }, []);

  // Local File System Access & Auto-save Hook
  const {
    fileName: localFileName,
    status: localFileStatus,
    lastSavedAt: localFileLastSavedAt,
    errorMessage: localFileErrorMessage,
    isSupported: isLocalFileSupported,
    openFile: handleOpenLocalFile,
    createNewFile: handleCreateNewLocalFile,
    saveAsNewFile: handleSaveAsNewLocalFile,
    requestPermissionAndReconnect: handleRequestLocalFilePermission,
    disconnectFile: handleDisconnectLocalFile,
    saveNow: handleSaveLocalFileNow,
    exportManualDownload: handleExportManualDownload,
    importManualFile: handleImportManualFile,
  } = useLocalFileStore({
    properties,
    fiscalYears,
    selectedFYId,
    companyInfo,
    onDataLoaded: handleDataLoadedFromFile,
  });

  // Active View Tab
  const [activeTab, setActiveTab] = useState<
    'properties' | 'sold_properties' | 'accounting' | 'inventory' | 'transactions' | 'rollover'
  >('properties');

  // Filter & Search & Sort State
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilterOption>('all');
  const [periodFilter, setPeriodFilter] = useState<PeriodFilterOption>('all');
  const [sortOption, setSortOption] = useState<SortOption>('code_asc');
  const [viewMode, setViewMode] = useState<'table' | 'cards'>('table');

  // Modal State
  const [isFormModalOpen, setIsFormModalOpen] = useState(false);
  const [editingProperty, setEditingProperty] = useState<Property | null>(null);
  const [formInitialTab, setFormInitialTab] = useState<'purchase' | 'incidental' | 'sales' | 'calculator'>('purchase');
  const [transactionsInitialSubTab, setTransactionsInitialSubTab] = useState<TransactionsSubTab | undefined>(undefined);

  const [isDetailModalOpen, setIsDetailModalOpen] = useState(false);
  const [detailProperty, setDetailProperty] = useState<Property | null>(null);

  const [isFYModalOpen, setIsFYModalOpen] = useState(false);
  const [fyModalInitialTab, setFyModalInitialTab] = useState<'list' | 'create' | 'rollover'>('list');
  const [isCompanyModalOpen, setIsCompanyModalOpen] = useState(false);
  const [isCsvImportOpen, setIsCsvImportOpen] = useState(false);

  // Active Fiscal Year
  const currentFY = useMemo(() => {
    return fiscalYears.find(y => y.id === selectedFYId) || fiscalYears[0] || {
      id: 'fy-2025',
      name: '第25期 (2025/04/01〜2026/03/31)',
      periodNumber: 25,
      startDate: '2025-04-01',
      endDate: '2026-03-31',
      isCurrent: true,
    };
  }, [fiscalYears, selectedFYId]);

  // Overall Financial Summary for current FY
  const accountingSummary = useMemo(() => {
    return calculateAccountingSummary(properties, currentFY);
  }, [properties, currentFY]);

  // Change Fiscal Year
  const handleSelectFiscalYear = (fyId: string) => {
    setSelectedFYId(fyId);
    saveSelectedFiscalYearId(fyId);
  };

  // Property Handlers
  const handleSaveProperty = (property: Property) => {
    const exists = properties.some(p => p.id === property.id);
    let updated: Property[];
    if (exists) {
      updated = properties.map(p => (p.id === property.id ? property : p));
    } else {
      updated = [property, ...properties];
    }
    setProperties(updated);
    saveProperties(updated);
  };

  const handleDeleteProperty = (propertyId: string) => {
    const updated = properties.filter(p => p.id !== propertyId);
    setProperties(updated);
    saveProperties(updated);
  };

  const handleOpenNewProperty = () => {
    setEditingProperty(null);
    setFormInitialTab('purchase');
    setIsFormModalOpen(true);
  };

  const handleEditProperty = (
    prop: Property,
    initialTab: 'purchase' | 'incidental' | 'sales' | 'calculator' = 'purchase'
  ) => {
    setEditingProperty(prop);
    setFormInitialTab(initialTab);
    setIsFormModalOpen(true);
  };

  const handleOpenDetail = (prop: Property) => {
    setDetailProperty(prop);
    setIsDetailModalOpen(true);
  };

  // Fiscal Years update
  const handleFiscalYearsUpdated = (
    updatedFYs: FiscalYear[],
    updatedProps: Property[],
    newSelectedFYId?: string
  ) => {
    setFiscalYears(updatedFYs);
    saveFiscalYears(updatedFYs);
    setProperties(updatedProps);
    saveProperties(updatedProps);
    if (newSelectedFYId) {
      setSelectedFYId(newSelectedFYId);
      saveSelectedFiscalYearId(newSelectedFYId);
    }
  };

  const handleResetData = () => {
    const reset = resetAllData();
    setProperties(reset.properties);
    setFiscalYears(reset.fiscalYears);
    setCompanyInfo(reset.companyInfo);
    setSelectedFYId('fy-1');
  };

  const handleSaveCompanyInfo = (updatedCompany: CompanyInfo) => {
    setCompanyInfo(updatedCompany);
    saveCompanyInfo(updatedCompany);
  };

  const handleImportCsv = (
    importedProperties: Property[],
    mode: 'append' | 'replace' | 'direct_update'
  ) => {
    let updated: Property[];
    if (mode === 'replace' || mode === 'direct_update') {
      updated = importedProperties;
    } else {
      // Append mode: merge, avoiding duplicate codes if any
      const existingCodeMap = new Set(properties.map(p => p.code));
      const filteredNew = importedProperties.map(newProp => {
        if (existingCodeMap.has(newProp.code)) {
          return newProp;
        }
        return newProp;
      });
      updated = [...properties, ...filteredNew];
    }
    setProperties(updated);
    saveProperties(updated);
  };

  // 当期物件一覧（進行中・保有中 ＋ 当期中に売却済みの物件）と、前期以前に売却済みの物件の仕分け
  const { currentPeriodProperties, priorSoldProperties } = useMemo(() => {
    const currentPeriod: Property[] = [];
    const priorSold: Property[] = [];

    properties.forEach(p => {
      if (isPropertySoldInPriorPeriod(p, currentFY, fiscalYears)) {
        // 前期以前に売却完了した物件 -> 売却済み台帳へ
        priorSold.push(p);
      } else {
        // 当期の進行中・保有中物件 ＋ 当期中に売却済みの物件 -> メインの物件一覧へ
        currentPeriod.push(p);
      }
    });

    return {
      currentPeriodProperties: currentPeriod,
      priorSoldProperties: priorSold,
    };
  }, [properties, currentFY, fiscalYears]);

  // 全物件の未払付随費用件数
  const unpaidCostsCount = useMemo(() => {
    return properties.reduce(
      (sum, p) =>
        sum + (p.incidentalCosts || []).filter(c => !c.paymentDate || !c.paymentDate.trim()).length,
      0
    );
  }, [properties]);

  // Filtered and Sorted Properties（当期の物件一覧: 進行中・保有中および当期売却済物件）
  const filteredProperties = useMemo(() => {
    return currentPeriodProperties
      .filter(property => {
        const fin = calculatePropertyFinancials(property, currentFY);

        // Search Query
        if (searchQuery.trim()) {
          const q = searchQuery.toLowerCase().trim();
          const matchCode = property.code ? property.code.toLowerCase().includes(q) : false;
          const matchName = property.name ? property.name.toLowerCase().includes(q) : false;
          const matchLoc = property.location ? property.location.toLowerCase().includes(q) : false;
          const matchSeller =
            property.sellerName?.toLowerCase().includes(q) ||
            (property.purchases || []).some(
              p =>
                p.sellerName?.toLowerCase().includes(q) ||
                p.sellerAddress?.toLowerCase().includes(q) ||
                p.label?.toLowerCase().includes(q)
            );
          const matchLandCategory = property.landCategory?.toLowerCase().includes(q) || false;
          const matchBuyer = (property.sales || []).some(s => s.buyerName?.toLowerCase().includes(q));
          const matchIncidentalPayee = (property.incidentalCosts || []).some(
            c =>
              c.payee?.toLowerCase().includes(q) ||
              c.costType?.toLowerCase().includes(q) ||
              c.customCostTypeName?.toLowerCase().includes(q) ||
              c.memo?.toLowerCase().includes(q)
          );
          const matchAttachments =
            (property.attachments || []).some(
              a => a.name?.toLowerCase().includes(q) || a.docType?.toLowerCase().includes(q)
            ) ||
            (property.purchases || []).some(p =>
              (p.attachments || []).some(
                a => a.name?.toLowerCase().includes(q) || a.docType?.toLowerCase().includes(q)
              )
            ) ||
            (property.incidentalCosts || []).some(c =>
              (c.attachments || []).some(
                a => a.name?.toLowerCase().includes(q) || a.docType?.toLowerCase().includes(q)
              )
            ) ||
            (property.sales || []).some(s =>
              (s.attachments || []).some(
                a => a.name?.toLowerCase().includes(q) || a.docType?.toLowerCase().includes(q)
              )
            );
          if (
            !matchCode &&
            !matchName &&
            !matchLoc &&
            !matchSeller &&
            !matchLandCategory &&
            !matchBuyer &&
            !matchIncidentalPayee &&
            !matchAttachments
          ) {
            return false;
          }
        }

        // Status Filter
        if (statusFilter === 'unpaid_incidental') {
          const hasUnpaid = (property.incidentalCosts || []).some(
            c => !c.paymentDate || !c.paymentDate.trim()
          );
          if (!hasUnpaid) return false;
        } else if (statusFilter !== 'all') {
          if (fin.status !== statusFilter) return false;
        }

        // Period Filter
        if (periodFilter === 'current_period_only') {
          if (!fin.isPurchasedInCurrentPeriod && !fin.isSoldInCurrentPeriod) return false;
        } else if (periodFilter === 'inventory_only') {
          if (fin.endingInventory <= 0) return false;
        } else if (periodFilter === 'sold_only') {
          if (!fin.isSoldInCurrentPeriod) return false;
        }

        return true;
      })
      .sort((a, b) => {
        const finA = calculatePropertyFinancials(a, currentFY);
        const finB = calculatePropertyFinancials(b, currentFY);

        switch (sortOption) {
          case 'code_asc':
            return (a.code || '').localeCompare(b.code || '', undefined, { numeric: true, sensitivity: 'base' });
          case 'code_desc':
            return (b.code || '').localeCompare(a.code || '', undefined, { numeric: true, sensitivity: 'base' });
          case 'inventory_desc':
            return finB.endingInventory - finA.endingInventory;
          case 'purchase_price_desc':
            return finB.totalAcquisitionCost - finA.totalAcquisitionCost;
          case 'sales_desc':
            return finB.totalSalesAmount - finA.totalSalesAmount;
          case 'created_desc':
          default:
            return (b.createdAt || '').localeCompare(a.createdAt || '');
        }
      });
  }, [currentPeriodProperties, searchQuery, statusFilter, periodFilter, sortOption, currentFY]);

  return (
    <div className="min-h-screen bg-slate-50/70 text-slate-900 flex flex-col font-sans text-sm">
      {/* Local File Notification Banner (アクセス許可要求・保存エラー・未選択案内) */}
      <LocalFileNotificationBanner
        fileName={localFileName}
        status={localFileStatus}
        errorMessage={localFileErrorMessage}
        onOpenFile={handleOpenLocalFile}
        onCreateNewFile={handleCreateNewLocalFile}
        onRequestPermission={handleRequestLocalFilePermission}
        onOpenModal={() => setIsLocalFileManagerOpen(true)}
        onSaveNow={handleSaveLocalFileNow}
      />

      {/* Global Header */}
      <Header
        currentFY={currentFY}
        fiscalYears={fiscalYears}
        onSelectFiscalYear={handleSelectFiscalYear}
        companyInfo={companyInfo}
        onOpenCompanyModal={() => setIsCompanyModalOpen(true)}
        activeTab={activeTab}
        onSelectTab={tab => {
          if (tab === 'rollover') {
            setFyModalInitialTab('rollover');
            setIsFYModalOpen(true);
          } else {
            if (tab === 'transactions' && unpaidCostsCount > 0 && !transactionsInitialSubTab) {
              setTransactionsInitialSubTab(undefined);
            }
            setActiveTab(tab);
          }
        }}
        soldCount={priorSoldProperties.length}
        unpaidCostsCount={unpaidCostsCount}
        onOpenNewPropertyModal={handleOpenNewProperty}
        onOpenFYModal={() => {
          setFyModalInitialTab('list');
          setIsFYModalOpen(true);
        }}
        onOpenCsvImport={() => setIsCsvImportOpen(true)}
        properties={properties}
        onDataUpdated={(newProps, newFYs, newCompany) => {
          setProperties(newProps);
          setFiscalYears(newFYs);
          if (newCompany) setCompanyInfo(newCompany);
        }}
        onResetData={handleResetData}
        // Local File Storage Props
        localFileName={localFileName}
        localFileStatus={localFileStatus}
        localFileLastSavedAt={localFileLastSavedAt}
        isLocalFileSupported={isLocalFileSupported}
        onOpenLocalFile={handleOpenLocalFile}
        onCreateNewLocalFile={handleCreateNewLocalFile}
        onRequestLocalFilePermission={handleRequestLocalFilePermission}
        onOpenLocalFileManagerModal={() => setIsLocalFileManagerOpen(true)}
        onSaveLocalFileNow={handleSaveLocalFileNow}
      />

      {/* Main Container */}
      <main className="flex-1 max-w-[1600px] w-full mx-auto px-3 sm:px-4 lg:px-6 py-3.5 space-y-3.5">
        {/* KPI Financial Overview Ribbon (High Density Modern Financial) */}
        <div id="kpi-overview-ribbon" className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-2.5 no-print">
          {/* 1. 当期仕入高 */}
          <div className="bg-white p-3 rounded-lg border border-slate-200 shadow-2xs hover:border-slate-300 transition-all">
            <div className="flex items-center justify-between text-slate-600 text-[11px] mb-0.5">
              <span className="font-bold text-slate-700">当期「仕入」科目</span>
              <div className="w-5 h-5 rounded bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
                <Receipt className="w-3 h-3" />
              </div>
            </div>
            <div className="text-base font-bold text-slate-900 font-mono whitespace-nowrap overflow-x-auto">
              {formatCurrency(accountingSummary.totalPurchaseAccount)}
            </div>
            <div className="text-[10px] text-slate-500 mt-0.5">本体＋付随費用合計</div>
          </div>

          {/* 2. 当期売上科目 (土地売上・建物売上) */}
          <div className="col-span-2 md:col-span-2 xl:col-span-2 bg-white p-3 rounded-lg border border-slate-200 shadow-2xs hover:border-slate-300 transition-all">
            <div className="flex items-center justify-between text-slate-600 text-[11px] mb-1.5">
              <span className="font-bold text-slate-700">当期「売上」科目</span>
              <div className="w-5 h-5 rounded bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
                <TrendingUp className="w-3 h-3" />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div className="bg-slate-50/80 px-2.5 py-1.5 rounded border border-slate-100 flex sm:block items-baseline justify-between gap-2 min-w-0">
                <span className="text-[10px] text-slate-500 block font-medium whitespace-nowrap">土地売上</span>
                <span className="text-sm font-bold text-emerald-800 font-mono block whitespace-nowrap tracking-tight">
                  {formatCurrency(accountingSummary.salesLandTotal)}
                </span>
              </div>
              <div className="bg-slate-50/80 px-2.5 py-1.5 rounded border border-slate-100 flex sm:block items-baseline justify-between gap-2 min-w-0">
                <span className="text-[10px] text-slate-500 block font-medium whitespace-nowrap">建物売上</span>
                <span className="text-sm font-bold text-teal-800 font-mono block whitespace-nowrap tracking-tight">
                  {formatCurrency(accountingSummary.salesBuildingTotal)}
                </span>
              </div>
            </div>
          </div>

          {/* 3. 当期売上原価 */}
          <div className="bg-white p-3 rounded-lg border border-slate-200 shadow-2xs hover:border-slate-300 transition-all">
            <div className="flex items-center justify-between text-slate-600 text-[11px] mb-0.5">
              <span className="font-bold text-slate-700">当期「売上原価」</span>
              <div className="w-5 h-5 rounded bg-amber-50 text-amber-600 flex items-center justify-center shrink-0">
                <Receipt className="w-3 h-3" />
              </div>
            </div>
            <div className="text-base font-bold text-amber-700 font-mono whitespace-nowrap overflow-x-auto">
              {formatCurrency(accountingSummary.costOfGoodsSoldTotal)}
            </div>
            <div className="text-[10px] text-slate-500 mt-0.5">一部売却按分＋完売原価</div>
          </div>

          {/* 4. 当期売上総利益 */}
          <div className="bg-white p-3 rounded-lg border border-slate-200 shadow-2xs hover:border-slate-300 transition-all">
            <div className="flex items-center justify-between text-slate-600 text-[11px] mb-0.5">
              <span className="font-bold text-slate-700">当期粗利益 (粗利率)</span>
              <div className="w-5 h-5 rounded bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
                <Percent className="w-3 h-3" />
              </div>
            </div>
            <div className="text-base font-bold text-slate-900 font-mono whitespace-nowrap overflow-x-auto">
              {formatCurrency(accountingSummary.grossProfit)}
            </div>
            <div className="text-[10px] text-slate-500 mt-0.5 font-semibold">
              利益率: {accountingSummary.profitMargin.toFixed(1)}%
            </div>
          </div>

          {/* 5. 期末商品棚卸高 */}
          <div className="bg-indigo-50/50 p-3 rounded-lg border border-indigo-200/80 shadow-2xs hover:border-indigo-300 transition-all">
            <div className="flex items-center justify-between text-indigo-950 text-[11px] mb-0.5">
              <span className="font-bold">「期末商品棚卸高」</span>
              <div className="w-5 h-5 rounded bg-indigo-100 text-indigo-700 flex items-center justify-center shrink-0">
                <Boxes className="w-3 h-3" />
              </div>
            </div>
            <div className="text-base font-bold text-indigo-900 font-mono whitespace-nowrap overflow-x-auto">
              {formatCurrency(accountingSummary.endingInventoryTotal)}
            </div>
            <div className="text-[10px] text-indigo-700 mt-0.5 font-medium">
              期末在庫残高合計
            </div>
          </div>
        </div>

        {/* TAB 1: PROPERTIES (物件一覧 & 総合収支) */}
        {activeTab === 'properties' && (
          <div className="space-y-3">
            <PropertyFilterBar
              searchQuery={searchQuery}
              onSearchChange={setSearchQuery}
              statusFilter={statusFilter}
              onStatusFilterChange={setStatusFilter}
              periodFilter={periodFilter}
              onPeriodFilterChange={setPeriodFilter}
              sortOption={sortOption}
              onSortOptionChange={setSortOption}
              viewMode={viewMode}
              onViewModeChange={setViewMode}
              totalCount={currentPeriodProperties.length}
              filteredCount={filteredProperties.length}
              soldCount={priorSoldProperties.length}
              onNavigateToSoldProperties={() => setActiveTab('sold_properties')}
              unpaidCostsCount={unpaidCostsCount}
              onNavigateToUnpaidCosts={() => {
                setTransactionsInitialSubTab('unpaid_costs');
                setActiveTab('transactions');
              }}
              onPrint={() => window.print()}
            />

            {viewMode === 'table' ? (
              <PropertyTableView
                properties={filteredProperties}
                currentFY={currentFY}
                companyInfo={companyInfo}
                statusFilterLabel={
                  statusFilter === 'all'
                    ? 'すべて'
                    : statusFilter === 'contracted_unsettled'
                    ? '仕入未決済'
                    : statusFilter === 'deposit_paid'
                    ? '手付金支払済'
                    : statusFilter === 'inventory'
                    ? '保有中 (棚卸)'
                    : statusFilter === 'partially_sold'
                    ? '一部売却済'
                    : statusFilter === 'unpaid_incidental'
                    ? '未払付随費用あり'
                    : '当期完売'
                }
                periodFilterLabel={
                  periodFilter === 'all'
                    ? '全期間の物件'
                    : periodFilter === 'current_period_only'
                    ? '当期取引のある物件'
                    : periodFilter === 'inventory_only'
                    ? '当期末棚卸残高のある物件のみ'
                    : '当期売却済みの物件のみ'
                }
                searchQuery={searchQuery}
                onEditProperty={handleEditProperty}
                onOpenDetail={handleOpenDetail}
                onDeleteProperty={handleDeleteProperty}
                onPrint={() => window.print()}
              />
            ) : (
              <PropertyCardView
                properties={filteredProperties}
                currentFY={currentFY}
                onEditProperty={handleEditProperty}
                onOpenDetail={handleOpenDetail}
                onDeleteProperty={handleDeleteProperty}
              />
            )}
          </div>
        )}

        {/* TAB: SOLD PROPERTIES (売却済み物件一覧・完売台帳) */}
        {activeTab === 'sold_properties' && (
          <SoldPropertiesView
            properties={properties}
            fiscalYears={fiscalYears}
            currentFY={currentFY}
            companyInfo={companyInfo}
            onSelectProperty={handleOpenDetail}
            onEditProperty={handleEditProperty}
            onDeleteProperty={handleDeleteProperty}
          />
        )}

        {/* TAB 2: ACCOUNTING (会計科目突合・決算照合) */}
        {activeTab === 'accounting' && (
          <AccountingCheckView
            properties={properties}
            currentFY={currentFY}
            onSelectProperty={handleOpenDetail}
          />
        )}

        {/* TAB 3: INVENTORY (期末棚卸一覧表) */}
        {activeTab === 'inventory' && (
          <InventoryReportView
            properties={properties}
            currentFY={currentFY}
            onSelectProperty={handleOpenDetail}
          />
        )}

        {/* TAB 4: TRANSACTIONS (当期取引一覧) */}
        {activeTab === 'transactions' && (
          <TransactionsView
            properties={properties}
            currentFY={currentFY}
            onSelectProperty={handleOpenDetail}
            onEditProperty={handleEditProperty}
            onUpdateProperty={handleSaveProperty}
            initialSubTab={transactionsInitialSubTab}
          />
        )}
      </main>

      {/* High Density Status Footer */}
      <footer className="bg-white border-t border-slate-200 py-2 px-4 text-[11px] text-slate-500 flex flex-wrap items-center justify-between gap-2 mt-auto">
        <div className="flex items-center space-x-3">
          <span className="flex items-center space-x-1">
            <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>
            <span className="font-semibold text-slate-700">システム稼働中</span>
          </span>
          <span className="text-slate-300">|</span>
          <span>
            選択事業年度: <strong className="text-slate-800">{currentFY.name}</strong>
          </span>
          <span className="text-slate-300">|</span>
          <span>
            登録物件総数: <strong className="text-slate-800">{properties.length}件</strong>
          </span>
        </div>
        <div className="flex items-center space-x-2 text-[10px] text-slate-400">
          <span>ローカル自動保存 (LocalStorage)</span>
          <span>•</span>
          <span>高密度モード (High Density UI)</span>
        </div>
      </footer>

      {/* Property Registration & Edit Modal */}
      <PropertyFormModal
        isOpen={isFormModalOpen}
        onClose={() => {
          setIsFormModalOpen(false);
          setEditingProperty(null);
          setFormInitialTab('purchase');
        }}
        onSave={handleSaveProperty}
        editingProperty={editingProperty}
        currentFY={currentFY}
        existingProperties={properties}
        initialTab={formInitialTab}
        companyInfo={companyInfo}
        onSaveCompanyInfo={handleSaveCompanyInfo}
      />

      {/* Property Detail & Profit/Loss Sheet Modal */}
      <PropertyDetailModal
        property={detailProperty}
        currentFY={currentFY}
        isOpen={isDetailModalOpen}
        onClose={() => {
          setIsDetailModalOpen(false);
          setDetailProperty(null);
        }}
        onEdit={handleEditProperty}
      />

      {/* Fiscal Year Modal (年度設定 & 決算繰越) */}
      <FiscalYearModal
        isOpen={isFYModalOpen}
        onClose={() => setIsFYModalOpen(false)}
        fiscalYears={fiscalYears}
        currentFY={currentFY}
        properties={properties}
        companyInfo={companyInfo}
        initialSubTab={fyModalInitialTab}
        onFiscalYearsUpdated={handleFiscalYearsUpdated}
        onSelectFiscalYear={handleSelectFiscalYear}
      />

      {/* Company Info Modal (会社・顧問先情報設定) */}
      <CompanyModal
        isOpen={isCompanyModalOpen}
        onClose={() => setIsCompanyModalOpen(false)}
        companyInfo={companyInfo}
        onSaveCompanyInfo={handleSaveCompanyInfo}
      />

      {/* CSV Import Modal (CSV一括取込) */}
      <CsvImportModal
        isOpen={isCsvImportOpen}
        onClose={() => setIsCsvImportOpen(false)}
        onImport={handleImportCsv}
        existingProperties={properties}
        currentFY={currentFY}
        companyInfo={companyInfo}
        onSaveCompanyInfo={handleSaveCompanyInfo}
      />

      {/* PC Local File Manager Modal (File System Access & Backups) */}
      <LocalFileManagerModal
        isOpen={isLocalFileManagerOpen}
        onClose={() => setIsLocalFileManagerOpen(false)}
        fileName={localFileName}
        status={localFileStatus}
        lastSavedAt={localFileLastSavedAt}
        errorMessage={localFileErrorMessage}
        isSupported={isLocalFileSupported}
        onOpenFile={handleOpenLocalFile}
        onCreateNewFile={handleCreateNewLocalFile}
        onSaveAsNewFile={handleSaveAsNewLocalFile}
        onRequestPermission={handleRequestLocalFilePermission}
        onDisconnectFile={handleDisconnectLocalFile}
        onSaveNow={handleSaveLocalFileNow}
        onExportDownload={() => handleExportManualDownload()}
        onImportFile={handleImportManualFile}
      />
    </div>
  );
}
