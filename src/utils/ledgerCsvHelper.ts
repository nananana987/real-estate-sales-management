import {
  Property,
  PropertyType,
  IncidentalCost,
  PurchaseRecord,
  RegisteredPayee,
} from '../types';
import { parseCsvRows, parseCostType } from './csvHelper';
import { generateNextPropertyCode } from './codeGenerator';
import { getPropertyPurchases, prorateFixedAssetTaxByPrice } from './calculations';

export type LedgerEntryKind =
  | 'purchase_land'
  | 'purchase_building'
  | 'fixed_asset_tax_land'
  | 'fixed_asset_tax_building'
  | 'fixed_asset_tax_prorate'
  | 'incidental_cost'
  | 'skip';

export interface LedgerPropertyCandidate {
  propertyId: string;
  code: string;
  location: string;
  score: number;
  matchReason: string;
}

export interface LedgerPayeeCandidate {
  value: string;
  source: 'registered' | 'history' | 'extracted' | 'token';
  defaultCostType?: string;
}

export interface LedgerContentCandidate {
  value: string;
  costType?: string;
  source: 'keyword' | 'bracket' | 'token';
}

export interface LedgerNewPropertyGroup {
  groupKey: string; // e.g. "new-1"
  coreAddress: string;
  location: string; // ユーザー編集可能（地番追記等）
  sellerName: string;
  codePreview: string;
}

export interface ParsedLedgerRow {
  id: string;
  rowIndex: number;
  enabled: boolean;
  accountHeader: string; // 例: "431 仕入高"
  searchNo: string;
  slipNo: string;
  rawDate: string;
  date: string; // YYYY-MM-DD
  counterAccountCode: string;
  counterAccountName: string; // 例: "普）三島信用金庫", "現金"
  rawSummary: string; // 摘要原文
  taxCode: string;
  taxRate: string; // 例: "10.00%"
  debitAmount: number;
  creditAmount: number;
  amount: number; // 借方 - 貸方

  // 摘要解析結果
  extractedAddress: string; // 抽出された住所文字列
  coreAddress: string; // 正規化コア住所（県・郡を除いた町域等）
  bracketExtraNotes: string[]; // カッコ内に含まれていた住所以外の文言

  // 候補リスト
  propertyCandidates: LedgerPropertyCandidate[];
  payeeCandidates: LedgerPayeeCandidate[];
  contentCandidates: LedgerContentCandidate[];
  costTypeCandidates: string[];

  // ユーザー選択・編集可能な確定値
  targetMode: 'existing' | 'new';
  targetPropertyId: string; // targetMode === 'existing' 時の物件ID
  newGroupKey: string; // targetMode === 'new' 時のグループキー
  entryKind: LedgerEntryKind;
  costType: string; // entryKind === 'incidental_cost' 時の費用区分
  payee: string; // 支払先 / 売主
  memo: string; // 内容・備考
  prorateLandBase?: number; // 固都税按分用の土地契約金額（未指定時は物件/CSVから自動取得）
  prorateBuildingBase?: number; // 固都税按分用の建物契約金額（未指定時は物件/CSVから自動取得）

  warnings: string[];
  errors: string[];
}

export interface LedgerParseResult {
  rows: ParsedLedgerRow[];
  newGroups: LedgerNewPropertyGroup[];
  skippedRowsCount: number;
  detectedAccountHeaders: string[];
}

// ============================================================================
// 文字列・日付・住所正規化ユーティリティ
// ============================================================================

function toHalfWidthAlnum(str: string): string {
  return str
    .replace(/[Ａ-Ｚａ-ｚ０-９]/g, s => String.fromCharCode(s.charCodeAt(0) - 0xfee0))
    .replace(/[．]/g, '.')
    .replace(/[／]/g, '/')
    .replace(/[－ー―‐]/g, '-');
}

function normalizeHeaderCell(val: string): string {
  return toHalfWidthAlnum(val || '')
    .replace(/[\s　_（）()]/g, '')
    .toLowerCase();
}

function parseLedgerNumber(val: string | undefined): number {
  if (!val) return 0;
  const clean = toHalfWidthAlnum(val)
    .replace(/[▲△]/g, '-')
    .replace(/[¥,，円\s　]/g, '');
  const num = parseFloat(clean);
  return isNaN(num) ? 0 : Math.round(num);
}

/**
 * 和暦・西暦対応の日付パース -> YYYY-MM-DD
 * 対応例: R8.9.18 / R08/09/18 / 令和8年9月18日 / 令和元年5月1日 / H31.4.30 / 2026/9/18 / 2026-09-18
 */
export function normalizeJapaneseDate(val: string | undefined): string {
  if (!val) return '';
  const s = toHalfWidthAlnum(val).trim();
  if (!s) return '';

  // 1. アルファベット和暦 (R8.9.18, R08/09/18, H30-5-1, S63.12.1)
  const alphaEraMatch = s.match(/^([RrHhSsMmTt])\s*(\d{1,2}|元)\s*[.\-\/年]\s*(\d{1,2})\s*[.\-\/月]\s*(\d{1,2})日?$/);
  if (alphaEraMatch) {
    const era = alphaEraMatch[1].toUpperCase();
    const eraYear = alphaEraMatch[2] === '元' ? 1 : parseInt(alphaEraMatch[2], 10);
    const month = parseInt(alphaEraMatch[3], 10);
    const day = parseInt(alphaEraMatch[4], 10);
    const baseYear =
      era === 'R' ? 2018 : era === 'H' ? 1988 : era === 'S' ? 1925 : era === 'T' ? 1911 : 1867;
    if (eraYear >= 1 && month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${baseYear + eraYear}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }

  // 2. 漢字和暦 (令和8年9月18日, 令和8.9.18, 平成30年12月1日)
  const kanjiEraMatch = s.match(/^(令和|平成|昭和|大正)\s*(\d{1,2}|元)\s*[.\-\/年]\s*(\d{1,2})\s*[.\-\/月]\s*(\d{1,2})日?$/);
  if (kanjiEraMatch) {
    const era = kanjiEraMatch[1];
    const eraYear = kanjiEraMatch[2] === '元' ? 1 : parseInt(kanjiEraMatch[2], 10);
    const month = parseInt(kanjiEraMatch[3], 10);
    const day = parseInt(kanjiEraMatch[4], 10);
    const baseYear =
      era === '令和' ? 2018 : era === '平成' ? 1988 : era === '昭和' ? 1925 : 1911;
    if (eraYear >= 1 && month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${baseYear + eraYear}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }

  // 3. 西暦 (2026/9/18, 2026-09-18, 2026.9.18, 2026年9月18日)
  const seirekiMatch = s.match(/^(\d{2,4})\s*[.\-\/年]\s*(\d{1,2})\s*[.\-\/月]\s*(\d{1,2})日?$/);
  if (seirekiMatch) {
    let year = parseInt(seirekiMatch[1], 10);
    if (seirekiMatch[1].length === 2) {
      year += 2000;
    }
    const month = parseInt(seirekiMatch[2], 10);
    const day = parseInt(seirekiMatch[3], 10);
    if (year >= 1900 && year <= 2100 && month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }

  // 4. 8桁数字 (20260918)
  const digits = s.replace(/\D/g, '');
  if (digits.length === 8) {
    return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
  }

  return '';
}

/**
 * 会計ソフトの元帳CSVかどうかを判定
 */
export function isAccountingLedgerCsv(csvText: string): boolean {
  const rawRows = parseCsvRows(csvText);
  if (rawRows.length === 0) return false;

  const inspectLimit = Math.min(rawRows.length, 6);
  for (let i = 0; i < inspectLimit; i++) {
    const normalizedCells = rawRows[i].map(normalizeHeaderCell);
    const hasSummary = normalizedCells.some(c => c === '摘要' || c.includes('摘要'));
    const hasDate = normalizedCells.some(
      c => c.includes('伝票日付') || c === '日付' || c.includes('年月日')
    );
    const hasLedgerMoney = normalizedCells.some(
      c => c.includes('借方') || c.includes('貸方') || c.includes('差引')
    );
    const hasCounterAccount = normalizedCells.some(
      c => c.includes('相手科目') || c.includes('検索no') || c.includes('伝票no')
    );
    if (hasSummary && hasDate && (hasLedgerMoney || hasCounterAccount)) {
      return true;
    }
  }
  return false;
}

// ============================================================================
// 住所正規化・物件候補マッチング
// ============================================================================

const PREFECTURES = [
  '北海道', '青森県', '岩手県', '宮城県', '秋田県', '山形県', '福島県',
  '茨城県', '栃木県', '群馬県', '埼玉県', '千葉県', '東京都', '神奈川県',
  '新潟県', '富山県', '石川県', '福井県', '山梨県', '長野県', '岐阜県',
  '静岡県', '愛知県', '三重県', '滋賀県', '京都府', '大阪府', '兵庫県',
  '奈良県', '和歌山県', '鳥取県', '島根県', '岡山県', '広島県', '山口県',
  '徳島県', '香川県', '愛媛県', '高知県', '福岡県', '佐賀県', '長崎県',
  '熊本県', '大分県', '宮崎県', '鹿児島県', '沖縄県',
];

/**
 * 比較用の住所正規化（スペース除去・全角半角統一）
 */
export function normalizeAddressString(addr: string): string {
  return toHalfWidthAlnum(addr || '')
    .replace(/[\s　]/g, '')
    .replace(/[（()）【】\[\]「」]/g, '')
    .trim();
}

/**
 * 都道府県・郡・末尾地番を除いたコア町域名を抽出
 * 例: "静岡県駿東郡長泉町中土狩123-4" -> "長泉町中土狩"
 * 例: "駿東郡長泉町中土狩" -> "長泉町中土狩"
 * 例: "長泉町中土狩" -> "長泉町中土狩"
 */
export function extractCoreAddress(addr: string): string {
  let s = normalizeAddressString(addr);
  if (!s) return '';

  // 先頭の都道府県を除去
  for (const pref of PREFECTURES) {
    if (s.startsWith(pref) && s.length > pref.length) {
      s = s.slice(pref.length);
      break;
    }
  }

  // 先頭の「〇〇郡」を除去（例: 駿東郡長泉町中土狩 -> 長泉町中土狩）
  const gunMatch = s.match(/^[^\d市町村区]{1,6}郡(.+)$/);
  if (gunMatch && gunMatch[1].length >= 2) {
    s = gunMatch[1];
  }

  // 末尾の地番・番地・号部分を除いた町域ベース（数字や丁目以降）
  const withoutLot = s.replace(/(?:字)?[\d一二三四五六七八九十百千]+(?:丁目|番地|番|号|-).*$/, '');
  return withoutLot.length >= 2 ? withoutLot : s;
}

/**
 * 既存の物件リストから、抽出住所に対する候補物件をスコア順に返す
 */
export function findPropertyCandidatesForAddress(
  extractedAddress: string,
  existingProperties: Property[]
): LedgerPropertyCandidate[] {
  const normHint = normalizeAddressString(extractedAddress);
  const coreHint = extractCoreAddress(extractedAddress);
  if (!normHint || existingProperties.length === 0) return [];

  const candidates: LedgerPropertyCandidate[] = [];

  existingProperties.forEach(prop => {
    const normLoc = normalizeAddressString(prop.location || '');
    const coreLoc = extractCoreAddress(prop.location || '');
    if (!normLoc) return;

    let score = 0;
    let matchReason = '';

    if (normLoc === normHint) {
      score = 100;
      matchReason = '住所完全一致';
    } else if (normLoc.includes(normHint)) {
      score = 92;
      matchReason = '住所前方・部分一致（地番候補）';
    } else if (normHint.includes(normLoc) && normLoc.length >= 3) {
      score = 86;
      matchReason = '物件所在地が摘要に含まれます';
    } else if (coreHint && coreLoc && coreLoc === coreHint) {
      score = 88;
      matchReason = '町域一致（地番候補）';
    } else if (
      coreHint &&
      coreLoc &&
      coreHint.length >= 3 &&
      coreLoc.length >= 3 &&
      (coreLoc.includes(coreHint) || coreHint.includes(coreLoc))
    ) {
      score = 78;
      matchReason = '町域部分一致（地番候補）';
    } else {
      // 最長共通部分文字列（市区町村・大字レベルで3文字以上一致）
      const commonLen = longestCommonSubstringLength(coreHint || normHint, coreLoc || normLoc);
      if (commonLen >= 4) {
        score = Math.min(72, 40 + commonLen * 5);
        matchReason = `住所類似（${commonLen}文字一致）`;
      }
    }

    if (score > 0) {
      candidates.push({
        propertyId: prop.id,
        code: prop.code,
        location: prop.location,
        score,
        matchReason,
      });
    }
  });

  return candidates.sort((a, b) => b.score - a.score || a.code.localeCompare(b.code));
}

function longestCommonSubstringLength(a: string, b: string): number {
  if (!a || !b) return 0;
  let maxLen = 0;
  const dp = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    for (let j = b.length; j >= 1; j--) {
      if (a[i - 1] === b[j - 1]) {
        dp[j] = dp[j - 1] + 1;
        if (dp[j] > maxLen) maxLen = dp[j];
      } else {
        dp[j] = 0;
      }
    }
  }
  return maxLen;
}

// ============================================================================
// 摘要パーサー（住所・支払先/売主・内容/費用区分を順不同＆スペースなし結合も解析）
// ============================================================================

interface KeywordRule {
  keyword: string;
  entryKind: LedgerEntryKind;
  costType?: string;
}

// 長いキーワード優先でマッチさせる
const CONTENT_KEYWORD_RULES: KeywordRule[] = [
  // 固定資産税精算金
  { keyword: '固定資産税等精算金', entryKind: 'fixed_asset_tax_land' },
  { keyword: '固定資産税精算金', entryKind: 'fixed_asset_tax_land' },
  { keyword: '固定資産税精算', entryKind: 'fixed_asset_tax_land' },
  { keyword: '固定資産税', entryKind: 'fixed_asset_tax_land' },
  { keyword: '固都税精算金', entryKind: 'fixed_asset_tax_land' },
  { keyword: '固都税精算', entryKind: 'fixed_asset_tax_land' },
  { keyword: '固都税', entryKind: 'fixed_asset_tax_land' },
  { keyword: '公租公課精算金', entryKind: 'fixed_asset_tax_land' },
  { keyword: '公租公課', entryKind: 'fixed_asset_tax_land' },
  { keyword: '都市計画税', entryKind: 'fixed_asset_tax_land' },

  // 登記費用
  { keyword: '所有権移転登記費', entryKind: 'incidental_cost', costType: '登記費用' },
  { keyword: '所有権移転登記', entryKind: 'incidental_cost', costType: '登記費用' },
  { keyword: '所有権移転費', entryKind: 'incidental_cost', costType: '登記費用' },
  { keyword: '所有権移転', entryKind: 'incidental_cost', costType: '登記費用' },
  { keyword: '所有権保存登記', entryKind: 'incidental_cost', costType: '登記費用' },
  { keyword: '抵当権抹消登記', entryKind: 'incidental_cost', costType: '登記費用' },
  { keyword: '抵当権抹消', entryKind: 'incidental_cost', costType: '登記費用' },
  { keyword: '滅失登記費用', entryKind: 'incidental_cost', costType: '登記費用' },
  { keyword: '滅失登記', entryKind: 'incidental_cost', costType: '登記費用' },
  { keyword: '分筆登記費用', entryKind: 'incidental_cost', costType: '測量費用' },
  { keyword: '分筆登記', entryKind: 'incidental_cost', costType: '測量費用' },
  { keyword: '表題登記', entryKind: 'incidental_cost', costType: '登記費用' },
  { keyword: '登記費用', entryKind: 'incidental_cost', costType: '登記費用' },
  { keyword: '登記料', entryKind: 'incidental_cost', costType: '登記費用' },
  { keyword: '登記報酬', entryKind: 'incidental_cost', costType: '登記費用' },
  { keyword: '登録免許税', entryKind: 'incidental_cost', costType: '登記費用' },
  { keyword: '登記', entryKind: 'incidental_cost', costType: '登記費用' },

  // 仲介手数料・紹介料
  { keyword: 'お客様紹介料', entryKind: 'incidental_cost', costType: '仲介手数料' },
  { keyword: 'お客様紹介', entryKind: 'incidental_cost', costType: '仲介手数料' },
  { keyword: '仲介手数料', entryKind: 'incidental_cost', costType: '仲介手数料' },
  { keyword: '紹介手数料', entryKind: 'incidental_cost', costType: '仲介手数料' },
  { keyword: '媒介手数料', entryKind: 'incidental_cost', costType: '仲介手数料' },
  { keyword: '紹介料', entryKind: 'incidental_cost', costType: '仲介手数料' },
  { keyword: '仲介料', entryKind: 'incidental_cost', costType: '仲介手数料' },
  { keyword: '仲介', entryKind: 'incidental_cost', costType: '仲介手数料' },

  // 解体費用
  { keyword: '解体工事費', entryKind: 'incidental_cost', costType: '解体費用' },
  { keyword: '解体工事', entryKind: 'incidental_cost', costType: '解体費用' },
  { keyword: '解体費用', entryKind: 'incidental_cost', costType: '解体費用' },
  { keyword: '解体費', entryKind: 'incidental_cost', costType: '解体費用' },
  { keyword: '残置物撤去費', entryKind: 'incidental_cost', costType: '解体費用' },
  { keyword: '残置物撤去', entryKind: 'incidental_cost', costType: '解体費用' },
  { keyword: '残置物処分', entryKind: 'incidental_cost', costType: '解体費用' },
  { keyword: '撤去費用', entryKind: 'incidental_cost', costType: '解体費用' },
  { keyword: '撤去費', entryKind: 'incidental_cost', costType: '解体費用' },
  { keyword: '解体', entryKind: 'incidental_cost', costType: '解体費用' },

  // 測量費用
  { keyword: '境界確定測量', entryKind: 'incidental_cost', costType: '測量費用' },
  { keyword: '確定測量費', entryKind: 'incidental_cost', costType: '測量費用' },
  { keyword: '確定測量', entryKind: 'incidental_cost', costType: '測量費用' },
  { keyword: '現況測量', entryKind: 'incidental_cost', costType: '測量費用' },
  { keyword: '測量費用', entryKind: 'incidental_cost', costType: '測量費用' },
  { keyword: '測量費', entryKind: 'incidental_cost', costType: '測量費用' },
  { keyword: '測量', entryKind: 'incidental_cost', costType: '測量費用' },
  { keyword: '分筆', entryKind: 'incidental_cost', costType: '測量費用' },
  { keyword: '境界', entryKind: 'incidental_cost', costType: '測量費用' },

  // 造成費用
  { keyword: '造成工事費', entryKind: 'incidental_cost', costType: '造成費用' },
  { keyword: '造成工事', entryKind: 'incidental_cost', costType: '造成費用' },
  { keyword: '造成費用', entryKind: 'incidental_cost', costType: '造成費用' },
  { keyword: '造成費', entryKind: 'incidental_cost', costType: '造成費用' },
  { keyword: '擁壁工事', entryKind: 'incidental_cost', costType: '造成費用' },
  { keyword: '外構工事', entryKind: 'incidental_cost', costType: '造成費用' },
  { keyword: '整地工事', entryKind: 'incidental_cost', costType: '造成費用' },
  { keyword: '伐採抜根', entryKind: 'incidental_cost', costType: '造成費用' },
  { keyword: '草刈り', entryKind: 'incidental_cost', costType: '造成費用' },
  { keyword: '草刈', entryKind: 'incidental_cost', costType: '造成費用' },
  { keyword: '除草', entryKind: 'incidental_cost', costType: '造成費用' },
  { keyword: '伐採', entryKind: 'incidental_cost', costType: '造成費用' },
  { keyword: '造成', entryKind: 'incidental_cost', costType: '造成費用' },

  // 印紙税
  { keyword: '収入印紙代', entryKind: 'incidental_cost', costType: '印紙税' },
  { keyword: '収入印紙', entryKind: 'incidental_cost', costType: '印紙税' },
  { keyword: '印紙代', entryKind: 'incidental_cost', costType: '印紙税' },
  { keyword: '印紙税', entryKind: 'incidental_cost', costType: '印紙税' },
  { keyword: '印紙', entryKind: 'incidental_cost', costType: '印紙税' },

  // 水道加入金・分担金
  { keyword: '水道加入金', entryKind: 'incidental_cost', costType: '水道加入金・分担金' },
  { keyword: '水道分担金', entryKind: 'incidental_cost', costType: '水道加入金・分担金' },
  { keyword: '給排水工事', entryKind: 'incidental_cost', costType: '水道加入金・分担金' },
  { keyword: '水道引込', entryKind: 'incidental_cost', costType: '水道加入金・分担金' },
  { keyword: '下水道', entryKind: 'incidental_cost', costType: '水道加入金・分担金' },
  { keyword: '水道', entryKind: 'incidental_cost', costType: '水道加入金・分担金' },

  // 設計・地盤調査費用
  { keyword: '地盤調査費', entryKind: 'incidental_cost', costType: '設計・地盤調査費用' },
  { keyword: '地盤調査', entryKind: 'incidental_cost', costType: '設計・地盤調査費用' },
  { keyword: '地盤改良', entryKind: 'incidental_cost', costType: '設計・地盤調査費用' },
  { keyword: '設計費用', entryKind: 'incidental_cost', costType: '設計・地盤調査費用' },
  { keyword: '設計費', entryKind: 'incidental_cost', costType: '設計・地盤調査費用' },
  { keyword: '設計料', entryKind: 'incidental_cost', costType: '設計・地盤調査費用' },
  { keyword: '開発許可', entryKind: 'incidental_cost', costType: '設計・地盤調査費用' },
  { keyword: '建築確認', entryKind: 'incidental_cost', costType: '設計・地盤調査費用' },

  // 修繕・リフォーム費用
  { keyword: 'リフォーム工事', entryKind: 'incidental_cost', costType: '修繕・リフォーム費用' },
  { keyword: 'リフォーム費', entryKind: 'incidental_cost', costType: '修繕・リフォーム費用' },
  { keyword: 'リフォーム', entryKind: 'incidental_cost', costType: '修繕・リフォーム費用' },
  { keyword: 'リノベーション', entryKind: 'incidental_cost', costType: '修繕・リフォーム費用' },
  { keyword: 'ハウスクリーニング', entryKind: 'incidental_cost', costType: '修繕・リフォーム費用' },
  { keyword: 'クリーニング', entryKind: 'incidental_cost', costType: '修繕・リフォーム費用' },
  { keyword: '修繕費', entryKind: 'incidental_cost', costType: '修繕・リフォーム費用' },
  { keyword: '修繕', entryKind: 'incidental_cost', costType: '修繕・リフォーム費用' },
  { keyword: '美装', entryKind: 'incidental_cost', costType: '修繕・リフォーム費用' },
  { keyword: '塗装工事', entryKind: 'incidental_cost', costType: '修繕・リフォーム費用' },

  // その他付随費用
  { keyword: '立退料', entryKind: 'incidental_cost', costType: 'その他' },
  { keyword: '管理費精算', entryKind: 'incidental_cost', costType: 'その他' },
  { keyword: '諸費用', entryKind: 'incidental_cost', costType: 'その他' },
  { keyword: '手数料', entryKind: 'incidental_cost', costType: 'その他' },

  // 建物・土地仕入明示キーワード
  { keyword: '建物代金', entryKind: 'purchase_building' },
  { keyword: '建物仕入', entryKind: 'purchase_building' },
  { keyword: '土地代金', entryKind: 'purchase_land' },
  { keyword: '土地仕入', entryKind: 'purchase_land' },
  { keyword: '売買代金', entryKind: 'purchase_land' },
  { keyword: '物件代金', entryKind: 'purchase_land' },
  { keyword: '残代金', entryKind: 'purchase_land' },
  { keyword: '手付金', entryKind: 'purchase_land' },
];

// 支払先・法人・士業らしさ判定パターン
const PAYEE_INDICATOR_REGEX =
  /(株式会社|有限会社|合同会社|合資会社|（株）|\(株\)|㈱|（有）|\(有\)|㈲|司法書士|土地家屋調査士|行政書士|税理士|弁護士|不動産|事務所|法人|工務店|建設|建築|土木|工業|産業|商事|ホーム|ハウス|設計|測量|解体|銀行|信金|信用金庫|様$|殿$|氏$|さん$)/;

// 住所らしさ判定パターン
const ADDRESS_INDICATOR_REGEX =
  /(北海道|東京都|京都府|大阪府|[^\s]{1,3}県|[^\s]{1,6}郡|[^\s]{1,6}市|[^\s]{1,6}区|[^\s]{1,6}町|[^\s]{1,6}村|丁目|番地|大字)/;

function isLikelyContentToken(token: string): boolean {
  return CONTENT_KEYWORD_RULES.some(r => token.includes(r.keyword));
}

function isLikelyAddressToken(token: string, existingProperties: Property[]): boolean {
  if (!token) return false;
  if (isLikelyContentToken(token)) return false;
  if (PAYEE_INDICATOR_REGEX.test(token)) return false;
  if (ADDRESS_INDICATOR_REGEX.test(token)) return true;
  // 登録済み物件所在地に含まれる地名トークンか確認（3文字以上）
  const norm = normalizeAddressString(token);
  if (norm.length >= 3) {
    return existingProperties.some(p => normalizeAddressString(p.location).includes(norm));
  }
  return false;
}

/**
 * 摘要から先頭の住所・カッコ内補足・残りのテキストを分離
 */
function splitLeadingAddressFromSummary(
  rawSummary: string,
  existingProperties: Property[]
): {
  extractedAddress: string;
  bracketExtraNotes: string[];
  remainder: string;
} {
  const trimmed = (rawSummary || '').trim();
  if (!trimmed) {
    return { extractedAddress: '', bracketExtraNotes: [], remainder: '' };
  }

  // 1. 先頭がカッコで囲まれているケース:
  //    例: （駿東郡長泉町中土狩　お客様紹介） 紹介料布田　孝志　様　紹介料
  //    例: （駿東郡長泉町中土狩）司法書士法人はなえみ 所有権移転費
  //    例: 【長泉町中土狩】 静なび
  const bracketMatch = trimmed.match(/^[（(\[【「『〈《]([^）)\]】」』〉》]+)[）)\]】」』〉》][\s　]*(.*)$/);
  if (bracketMatch) {
    const inside = bracketMatch[1].trim();
    const after = bracketMatch[2].trim();
    const insideTokens = inside.split(/[\s　]+/).filter(Boolean);

    const addrParts: string[] = [];
    const extraParts: string[] = [];

    insideTokens.forEach((tok, idx) => {
      if (idx === 0) {
        // 先頭トークンは原則住所だが、内容キーワードそのものなら分離
        if (isLikelyContentToken(tok) && !ADDRESS_INDICATOR_REGEX.test(tok)) {
          extraParts.push(tok);
        } else {
          addrParts.push(tok);
        }
      } else if (
        extraParts.length === 0 &&
        isLikelyAddressToken(tok, existingProperties) &&
        !isLikelyContentToken(tok)
      ) {
        addrParts.push(tok);
      } else {
        extraParts.push(tok);
      }
    });

    return {
      extractedAddress: addrParts.join(' '),
      bracketExtraNotes: extraParts,
      remainder: after,
    };
  }

  // 2. カッコなしケース:
  //    例: 長泉町中土狩　静なび
  //    例: 長泉町中土狩　静なび固定資産税精算金
  //    例: 静岡県 駿東郡長泉町中土狩 静なび
  const tokens = trimmed.split(/[\s　]+/).filter(Boolean);
  if (tokens.length === 0) {
    return { extractedAddress: '', bracketExtraNotes: [], remainder: '' };
  }

  const addrParts: string[] = [tokens[0]];
  let nextIdx = 1;

  // 2つ目以降のトークンも住所の続き（例: "静岡県" + "駿東郡長泉町中土狩" や "長泉町" + "中土狩"）なら結合
  while (nextIdx < tokens.length) {
    const tok = tokens[nextIdx];
    if (
      !isLikelyContentToken(tok) &&
      !PAYEE_INDICATOR_REGEX.test(tok) &&
      (ADDRESS_INDICATOR_REGEX.test(tok) ||
        /^[\d０-９]+[-－ー][\d０-９]+/.test(tok) ||
        (addrParts.length === 1 && PREFECTURES.includes(addrParts[0])))
    ) {
      addrParts.push(tok);
      nextIdx++;
    } else {
      break;
    }
  }

  return {
    extractedAddress: addrParts.join(''),
    bracketExtraNotes: [],
    remainder: tokens.slice(nextIdx).join(' '),
  };
}

/**
 * 残余テキストから支払先/売主候補・内容候補・登録区分・費用区分を抽出
 * ※支払先と内容が順不同でも、スペース無しで連結していても（例: "紹介料布田　孝志　様　紹介料"、"静なび固定資産税精算金"）綺麗に分解する
 */
function parseRemainderDetails(
  remainder: string,
  bracketExtraNotes: string[],
  taxRate: string,
  registeredPayees: RegisteredPayee[],
  historicalPayees: string[]
): {
  inferredEntryKind: LedgerEntryKind;
  inferredCostType: string;
  inferredPayee: string;
  inferredMemo: string;
  payeeCandidates: LedgerPayeeCandidate[];
  contentCandidates: LedgerContentCandidate[];
  costTypeCandidates: string[];
} {
  const payeeCandidates: LedgerPayeeCandidate[] = [];
  const contentCandidates: LedgerContentCandidate[] = [];
  const costTypeSet = new Set<string>();

  const addPayeeCandidate = (
    val: string,
    source: LedgerPayeeCandidate['source'],
    defaultCostType?: string
  ) => {
    const cleaned = val.trim().replace(/^[\s　・,/／]+|[\s　・,/／]+$/g, '');
    if (!cleaned || cleaned.length < 1) return;
    if (!payeeCandidates.some(c => c.value === cleaned)) {
      payeeCandidates.push({ value: cleaned, source, defaultCostType });
    }
  };

  const addContentCandidate = (
    val: string,
    source: LedgerContentCandidate['source'],
    costType?: string
  ) => {
    const cleaned = val.trim();
    if (!cleaned) return;
    if (!contentCandidates.some(c => c.value === cleaned)) {
      contentCandidates.push({ value: cleaned, source, costType });
    }
    if (costType) {
      costTypeSet.add(costType);
    }
  };

  // カッコ内にあった住所以外の文言を内容候補に追加
  bracketExtraNotes.forEach(note => {
    const matchedRule = CONTENT_KEYWORD_RULES.find(r => note.includes(r.keyword));
    addContentCandidate(note, 'bracket', matchedRule?.costType);
  });

  // 1. 登録済み相手先マスタとの照合（長い名前優先）
  const sortedRegistered = [...registeredPayees].sort((a, b) => b.name.length - a.name.length);
  let matchedRegisteredPayee: RegisteredPayee | null = null;
  let workingText = remainder;

  for (const rp of sortedRegistered) {
    if (rp.name && workingText.includes(rp.name)) {
      addPayeeCandidate(rp.name, 'registered', rp.defaultCostType);
      if (!matchedRegisteredPayee) {
        matchedRegisteredPayee = rp;
      }
      if (rp.defaultCostType) {
        costTypeSet.add(rp.defaultCostType);
      }
    }
  }

  // 2. 過去物件の支払先・売主履歴との照合（長い名前優先）
  const sortedHistory = [...historicalPayees].sort((a, b) => b.length - a.length);
  for (const hp of sortedHistory) {
    if (hp && hp.length >= 2 && workingText.includes(hp)) {
      addPayeeCandidate(hp, 'history');
    }
  }

  // 3. 内容キーワードを検出＆テキストから分離して「内容候補」と「支払先候補」を抽出
  let matchedRules: KeywordRule[] = [];
  let strippedForPayee = workingText;

  // スペース区切りの生トークンも先に保持（敬称「様/殿/氏」が前の氏名トークンと分かれている場合は結合）
  const rawTokens = workingText.split(/[\s　]+/).filter(Boolean);

  // キーワード検出（長いキーワードから順に置換して分離）
  const sortedRules = [...CONTENT_KEYWORD_RULES].sort((a, b) => b.keyword.length - a.keyword.length);
  // マスク用文字列で重複マッチを防ぎつつ順番に検出
  let scanText = `${bracketExtraNotes.join(' ')} ${workingText}`;
  for (const rule of sortedRules) {
    if (scanText.includes(rule.keyword)) {
      matchedRules.push(rule);
      addContentCandidate(rule.keyword, 'keyword', rule.costType);
      // 既に長いキーワードがマッチした部分はマスク
      scanText = scanText.split(rule.keyword).join(' ');
    }
    if (strippedForPayee.includes(rule.keyword)) {
      strippedForPayee = strippedForPayee.split(rule.keyword).join(' ');
    }
  }

  // 4. キーワードを除去した残りから支払先候補を組み立てる
  //    例: "紹介料布田　孝志　様　紹介料" -> strippedForPayee = " 布田　孝志　様  " -> "布田 孝志 様"
  //    例: "静なび固定資産税精算金" -> strippedForPayee = "静なび " -> "静なび"
  //    例: "司法書士法人はなえみ 所有権移転費" -> strippedForPayee = "司法書士法人はなえみ  " -> "司法書士法人はなえみ"
  const payeeRemainderTokens = strippedForPayee
    .split(/[\s　]+/)
    .map(t => t.trim())
    .filter(t => t.length > 0 && !/^[・,、/／\-ー]+$/.test(t));

  if (payeeRemainderTokens.length > 0) {
    // 結合した全体文字列（例: "布田 孝志 様" や "司法書士法人はなえみ"）
    const joinedPayee = payeeRemainderTokens.join(' ');
    addPayeeCandidate(joinedPayee, 'extracted');

    // スペースなし版も氏名以外なら検討（人名+様はスペースあり優先）
    if (payeeRemainderTokens.length > 1) {
      // 法人名・士業名らしいトークンがあれば単独でも候補に追加
      payeeRemainderTokens.forEach(tok => {
        if (tok !== '様' && tok !== '殿' && tok !== '氏' && tok !== 'さん') {
          if (PAYEE_INDICATOR_REGEX.test(tok) || tok.length >= 2) {
            addPayeeCandidate(tok, 'token');
          }
        }
      });
    }
  }

  // 5. 生トークンも候補に追加（順不同で思わぬパターンだった場合でも1クリックで選べるように）
  const mergedRawTokens: string[] = [];
  for (let i = 0; i < rawTokens.length; i++) {
    const cur = rawTokens[i];
    const next = rawTokens[i + 1];
    if (next && /^(様|殿|氏|さん)$/.test(next)) {
      mergedRawTokens.push(`${cur} ${next}`);
      i++;
    } else {
      mergedRawTokens.push(cur);
    }
  }

  mergedRawTokens.forEach(tok => {
    if (!isLikelyContentToken(tok)) {
      addPayeeCandidate(tok, 'token');
    } else {
      addContentCandidate(tok, 'token', parseCostType(tok).costType);
    }
  });

  // 司法書士・調査士などの士業名が支払先に含まれる場合は対応する費用区分も推定
  const fullRemainderAndPayee = `${remainder} ${payeeCandidates.map(c => c.value).join(' ')}`;
  const isTaxable = Boolean(taxRate && parseFloat(toHalfWidthAlnum(taxRate)) > 0);

  // 6. 登録区分 (entryKind) と 費用区分 (costType) の自動判定
  let inferredEntryKind: LedgerEntryKind = 'purchase_land';
  let inferredCostType = 'その他';

  const taxRule = matchedRules.find(
    r => r.entryKind === 'fixed_asset_tax_land' || r.entryKind === 'fixed_asset_tax_building'
  );
  const incidentalRule = matchedRules.find(r => r.entryKind === 'incidental_cost');
  const bldgPurchaseRule = matchedRules.find(r => r.entryKind === 'purchase_building');
  const landPurchaseRule = matchedRules.find(r => r.entryKind === 'purchase_land');

  if (taxRule) {
    inferredEntryKind =
      isTaxable || fullRemainderAndPayee.includes('建物')
        ? 'fixed_asset_tax_building'
        : 'fixed_asset_tax_land';
  } else if (incidentalRule) {
    inferredEntryKind = 'incidental_cost';
    inferredCostType = incidentalRule.costType || 'その他';
  } else if (matchedRegisteredPayee?.defaultCostType) {
    inferredEntryKind = 'incidental_cost';
    inferredCostType = matchedRegisteredPayee.defaultCostType;
  } else if (/司法書士/.test(fullRemainderAndPayee)) {
    inferredEntryKind = 'incidental_cost';
    inferredCostType = '登記費用';
    costTypeSet.add('登記費用');
  } else if (/土地家屋調査士|測量/.test(fullRemainderAndPayee)) {
    inferredEntryKind = 'incidental_cost';
    inferredCostType = '測量費用';
    costTypeSet.add('測量費用');
  } else if (bldgPurchaseRule || fullRemainderAndPayee.includes('建物')) {
    inferredEntryKind = 'purchase_building';
  } else if (landPurchaseRule) {
    inferredEntryKind = 'purchase_land';
  } else if (isTaxable) {
    // 課税(10%)で明確な仕入本体キーワードがない場合は建物仕入または付随費用の可能性が高い
    // 支払先に法人・工務店・業者などがあれば付随費用、そうでなければ建物仕入
    inferredEntryKind = 'purchase_building';
  } else {
    inferredEntryKind = 'purchase_land';
  }

  // 紹介料が含まれる場合は「仲介手数料」に加えて「紹介料」も費用区分候補に出す
  if (fullRemainderAndPayee.includes('紹介料') || fullRemainderAndPayee.includes('お客様紹介')) {
    costTypeSet.add('紹介料');
    costTypeSet.add('仲介手数料');
  }
  if (inferredEntryKind === 'incidental_cost' && inferredCostType) {
    costTypeSet.add(inferredCostType);
  }

  // 最適な支払先と備考メモの初期値
  const inferredPayee = payeeCandidates[0]?.value || '';

  // 備考メモ初期値: 内容候補を重複なく連結（空なら残余テキスト）
  const memoParts = contentCandidates
    .filter(c => c.source === 'bracket' || c.source === 'keyword')
    .map(c => c.value);
  const inferredMemo = memoParts.length > 0 ? Array.from(new Set(memoParts)).join(' / ') : '';

  return {
    inferredEntryKind,
    inferredCostType,
    inferredPayee,
    inferredMemo,
    payeeCandidates,
    contentCandidates,
    costTypeCandidates: Array.from(costTypeSet),
  };
}

// ============================================================================
// メイン: 会計ソフト元帳CSVパーサー
// ============================================================================

export function parseAccountingLedgerCsv(
  csvText: string,
  existingProperties: Property[],
  registeredPayees: RegisteredPayee[] = []
): LedgerParseResult {
  const rawRows = parseCsvRows(csvText);
  if (rawRows.length === 0) {
    return { rows: [], newGroups: [], skippedRowsCount: 0, detectedAccountHeaders: [] };
  }

  // ヘッダー行を検出（先頭6行以内）
  let headerRowIdx = 0;
  for (let i = 0; i < Math.min(rawRows.length, 6); i++) {
    const norm = rawRows[i].map(normalizeHeaderCell);
    if (
      norm.some(c => c.includes('摘要')) &&
      norm.some(c => c.includes('日付') || c.includes('年月日'))
    ) {
      headerRowIdx = i;
      break;
    }
  }

  const headerCells = rawRows[headerRowIdx].map(normalizeHeaderCell);
  const findCol = (keywords: string[], fallback = -1): number => {
    const idx = headerCells.findIndex(h =>
      keywords.some(k => h === normalizeHeaderCell(k) || h.includes(normalizeHeaderCell(k)))
    );
    return idx >= 0 ? idx : fallback;
  };

  const colSearchNo = findCol(['検索no', '検索番号'], 1);
  const colSlipNo = findCol(['伝票no', '伝票番号'], 2);
  const colDate = findCol(['伝票日付', '日付', '年月日'], 3);
  const colCounterCode = findCol(['相手科目コード', '相手コード'], 4);
  const colCounterName = findCol(['相手科目名称', '相手科目名', '相手科目'], 5);
  const colSummary = findCol(['摘要', '内容'], 6);
  const colTaxCode = findCol(['消費税コード', '税コード'], 7);
  const colTaxRate = findCol(['消費税率', '税率'], 8);
  const colDebit = findCol(['借方金額', '借方'], 9);
  const colCredit = findCol(['貸方金額', '貸方'], 10);

  // 過去物件から支払先・売主の履歴リストを収集
  const historicalPayees = Array.from(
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

  let currentAccountHeader = '';
  const detectedAccountHeaders: string[] = [];
  let skippedRowsCount = 0;
  const parsedRows: ParsedLedgerRow[] = [];

  // 新規物件グループの管理（同じコア住所の行は自動的に同じ新規物件グループに束ねる）
  const coreToNewGroupMap = new Map<string, LedgerNewPropertyGroup>();
  let tempPropsForCode = [...existingProperties];

  const getOrCreateNewGroup = (extractedAddress: string, coreAddress: string, sellerHint: string): LedgerNewPropertyGroup => {
    const keyBase = coreAddress || normalizeAddressString(extractedAddress) || '未設定物件';
    const existing = coreToNewGroupMap.get(keyBase);
    if (existing) {
      // より詳しい住所表記（例: "長泉町中土狩" より "駿東郡長泉町中土狩"）があれば採用
      if (extractedAddress.length > existing.location.length) {
        existing.location = extractedAddress;
      }
      if (!existing.sellerName && sellerHint) {
        existing.sellerName = sellerHint;
      }
      return existing;
    }

    const groupNum = coreToNewGroupMap.size + 1;
    const codePreview = generateNextPropertyCode(tempPropsForCode);
    const group: LedgerNewPropertyGroup = {
      groupKey: `new-${groupNum}`,
      coreAddress: keyBase,
      location: extractedAddress || `新規物件#${groupNum}`,
      sellerName: sellerHint || '',
      codePreview,
    };
    coreToNewGroupMap.set(keyBase, group);

    // 連番採番を正しく進めるためダミー追加
    tempPropsForCode.push({
      id: `temp-group-${groupNum}`,
      code: codePreview,
      location: group.location,
      sellerName: '',
      sellerAddress: '',
      propertyType: 'land',
      landCategory: '宅地',
      landArea: 0,
      contractDate: '',
      landPurchasePrice: 0,
      buildingPurchasePrice: 0,
      incidentalCosts: [],
      sales: [],
      createdAt: '',
      updatedAt: '',
    });

    return group;
  };

  for (let i = headerRowIdx + 1; i < rawRows.length; i++) {
    const row = rawRows[i];
    const getCell = (idx: number) => (idx >= 0 && idx < row.length ? (row[idx] || '').trim() : '');

    const col0 = (row[0] || '').trim();
    const rawDate = getCell(colDate);
    const rawSummary = getCell(colSummary);
    const debitAmount = parseLedgerNumber(getCell(colDebit));
    const creditAmount = parseLedgerNumber(getCell(colCredit));

    // 勘定科目見出し行 (例: "431 仕入高,,,,,,,,,,,,,")
    if (col0 && !rawDate && debitAmount === 0 && creditAmount === 0) {
      currentAccountHeader = col0;
      if (!detectedAccountHeaders.includes(col0)) {
        detectedAccountHeaders.push(col0);
      }
      skippedRowsCount++;
      continue;
    }

    // 集計行・月計行・繰越行・空行はスキップ（例: "※※月計※※", "※※累計※※", "【月計】", "前期繰越" 等）
    const isSummaryMarkerCell = (cell: string): boolean => {
      const compact = (cell || '').replace(/[\s　]/g, '');
      if (!compact) return false;
      if (/^[※\*＊\-ー―=＝【\[\(（<＜≪]*?(?:月計|累計|合計|小計|当月計|当期計|総計|前期繰越|次期繰越|繰越残高|前月繰越|次月繰越)[※\*＊\-ー―=＝】\]\)）>＞≫]*$/.test(compact)) {
        return true;
      }
      if (/※+.*?(?:月計|累計|合計|小計|当月計|当期計|総計|繰越).*?※*/.test(compact)) {
        return true;
      }
      return false;
    };

    if (
      (!rawDate && debitAmount === 0 && creditAmount === 0) ||
      isSummaryMarkerCell(rawSummary) ||
      isSummaryMarkerCell(col0) ||
      isSummaryMarkerCell(rawDate) ||
      row.some(cell => isSummaryMarkerCell(cell))
    ) {
      skippedRowsCount++;
      continue;
    }

    const amount = debitAmount !== 0 ? debitAmount : creditAmount !== 0 ? -creditAmount : 0;
    const date = normalizeJapaneseDate(rawDate);
    const taxCode = getCell(colTaxCode);
    const taxRate = getCell(colTaxRate);
    const searchNo = getCell(colSearchNo);
    const slipNo = getCell(colSlipNo);
    const counterAccountCode = getCell(colCounterCode);
    const counterAccountName = getCell(colCounterName);

    const warnings: string[] = [];
    const errors: string[] = [];

    if (!date) {
      if (rawDate) {
        warnings.push(`伝票日付「${rawDate}」を自動変換できなかったため日付を確認してください`);
      } else {
        warnings.push('伝票日付が空欄です');
      }
    }

    if (amount === 0) {
      warnings.push('金額が0円です');
    } else if (debitAmount === 0 && creditAmount > 0) {
      warnings.push('貸方金額のためマイナス（返金・取消等）として計上します');
    }

    // 摘要解析
    const { extractedAddress, bracketExtraNotes, remainder } = splitLeadingAddressFromSummary(
      rawSummary,
      existingProperties
    );
    const coreAddress = extractCoreAddress(extractedAddress);

    // 既存物件候補を検索
    const propertyCandidates = findPropertyCandidatesForAddress(
      extractedAddress,
      existingProperties
    );

    // 支払先・内容・区分を解析
    const details = parseRemainderDetails(
      remainder,
      bracketExtraNotes,
      taxRate,
      registeredPayees,
      historicalPayees
    );

    // 新規物件グループも必ず用意しておく（ユーザーが既存物件から新規物件へ切替できるように）
    const sellerHintForGroup =
      details.inferredEntryKind === 'purchase_land' ||
      details.inferredEntryKind === 'purchase_building' ||
      details.inferredEntryKind === 'fixed_asset_tax_land' ||
      details.inferredEntryKind === 'fixed_asset_tax_building' ||
      details.inferredEntryKind === 'fixed_asset_tax_prorate'
        ? details.inferredPayee
        : '';
    const newGroup = getOrCreateNewGroup(extractedAddress, coreAddress, sellerHintForGroup);

    // 初期ターゲットの決定
    let targetMode: 'existing' | 'new' = 'new';
    let targetPropertyId = '';
    if (propertyCandidates.length > 0 && propertyCandidates[0].score >= 78) {
      targetMode = 'existing';
      targetPropertyId = propertyCandidates[0].propertyId;
      if (propertyCandidates.length >= 2 && propertyCandidates[1].score >= 78) {
        warnings.push(
          `住所一致する既存物件が${propertyCandidates.filter(c => c.score >= 78).length}件あります。地番を確認して候補から選択してください`
        );
      }
    } else if (!extractedAddress) {
      warnings.push('摘要から物件住所を特定できませんでした。対象物件を選択してください');
    }

    parsedRows.push({
      id: `ledger-row-${i + 1}`,
      rowIndex: i + 1,
      enabled: amount !== 0,
      accountHeader: currentAccountHeader,
      searchNo,
      slipNo,
      rawDate,
      date: date || new Date().toISOString().slice(0, 10),
      counterAccountCode,
      counterAccountName,
      rawSummary,
      taxCode,
      taxRate,
      debitAmount,
      creditAmount,
      amount,
      extractedAddress,
      coreAddress,
      bracketExtraNotes,
      propertyCandidates,
      payeeCandidates: details.payeeCandidates,
      contentCandidates: details.contentCandidates,
      costTypeCandidates: details.costTypeCandidates,
      targetMode,
      targetPropertyId,
      newGroupKey: newGroup.groupKey,
      entryKind: details.inferredEntryKind,
      costType: details.inferredCostType,
      payee: details.inferredPayee,
      memo: details.inferredMemo,
      warnings,
      errors,
    });
  }

  // 2nd pass: 土地＋建物の取引で固定資産税精算金が分かれていない場合、自動で按分区分を初期提案する
  parsedRows.forEach(r => {
    if (r.entryKind !== 'fixed_asset_tax_land') return;
    // 既に摘要に「土地」「建物」の明示や課税税率がある場合はそのままにする
    if (r.rawSummary.includes('土地') || r.rawSummary.includes('建物')) return;
    if (r.taxRate && parseFloat(toHalfWidthAlnum(r.taxRate)) > 0) return;

    // 同じ物件対象に既に建物分の固都税行が別で存在するなら分割済みとみなす
    const sameTargetHasBldgTax = parsedRows.some(
      other =>
        other.id !== r.id &&
        other.entryKind === 'fixed_asset_tax_building' &&
        other.targetMode === r.targetMode &&
        (r.targetMode === 'existing'
          ? other.targetPropertyId === r.targetPropertyId
          : other.newGroupKey === r.newGroupKey)
    );
    if (sameTargetHasBldgTax) return;

    const basis = getEffectiveProrateBasis(r, parsedRows, existingProperties);
    if (basis.landBase > 0 && basis.buildingBase > 0) {
      r.entryKind = 'fixed_asset_tax_prorate';
    }
  });

  return {
    rows: parsedRows,
    newGroups: Array.from(coreToNewGroupMap.values()),
    skippedRowsCount,
    detectedAccountHeaders,
  };
}

/**
 * 元帳CSV行に対する「固定資産税精算金の按分基準（土地契約金額・建物契約金額）」を算出する
 * 1. 行に手入力の上書き値があればそれを優先
 * 2. なければ対象物件（既存物件の仕入金額＋今回のCSVで同一物件に紐づく土地・建物仕入行）から自動集計
 */
export function getEffectiveProrateBasis(
  row: ParsedLedgerRow,
  allRows: ParsedLedgerRow[],
  existingProperties: Property[]
): { landBase: number; buildingBase: number; isManualOverride: boolean; sourceLabel: string } {
  const isManualOverride =
    row.prorateLandBase !== undefined || row.prorateBuildingBase !== undefined;

  let autoLand = 0;
  let autoBldg = 0;
  const sourceParts: string[] = [];

  if (row.targetMode === 'existing' && row.targetPropertyId) {
    const existingProp = existingProperties.find(p => p.id === row.targetPropertyId);
    if (existingProp) {
      const purchases = getPropertyPurchases(existingProp);
      const exLand = purchases.reduce((s, p) => s + (p.landPurchasePrice || 0), 0);
      const exBldg = purchases.reduce(
        (s, p) => s + (p.buildingPurchasePrice || 0) + (p.buildingPurchaseTax || 0),
        0
      );
      if (exLand > 0 || exBldg > 0) {
        autoLand += exLand;
        autoBldg += exBldg;
        sourceParts.push('登録済物件');
      }
    }
  }

  let csvLand = 0;
  let csvBldg = 0;
  allRows.forEach(other => {
    if (!other.enabled || other.entryKind === 'skip') return;
    const sameTarget =
      other.targetMode === row.targetMode &&
      (row.targetMode === 'existing'
        ? Boolean(row.targetPropertyId) && other.targetPropertyId === row.targetPropertyId
        : other.newGroupKey === row.newGroupKey);
    if (!sameTarget) return;

    if (other.entryKind === 'purchase_land') {
      csvLand += Math.max(0, other.amount);
    } else if (other.entryKind === 'purchase_building') {
      csvBldg += Math.max(0, other.amount);
    }
  });

  if (csvLand > 0 || csvBldg > 0) {
    autoLand += csvLand;
    autoBldg += csvBldg;
    sourceParts.push('元帳CSV仕入行');
  }

  const landBase = row.prorateLandBase !== undefined ? row.prorateLandBase : autoLand;
  const buildingBase = row.prorateBuildingBase !== undefined ? row.prorateBuildingBase : autoBldg;

  return {
    landBase,
    buildingBase,
    isManualOverride,
    sourceLabel: isManualOverride
      ? '手入力値'
      : sourceParts.length > 0
      ? sourceParts.join('＋') + 'から自動取得'
      : '契約金額未検出',
  };
}

// ============================================================================
// 選択・編集済みの元帳行を Property[] に適用（新規作成 ＋ 既存物件へ統合）
// ============================================================================

export function applyLedgerRowsToProperties(
  existingProperties: Property[],
  rows: ParsedLedgerRow[],
  newGroups: LedgerNewPropertyGroup[],
  fiscalYearId: string
): {
  updatedProperties: Property[];
  createdPropertiesCount: number;
  updatedPropertiesCount: number;
  appliedPurchaseCount: number;
  appliedIncidentalCount: number;
} {
  const activeRows = rows.filter(r => r.enabled && r.entryKind !== 'skip' && r.amount !== 0);
  const now = new Date().toISOString();

  let createdPropertiesCount = 0;
  let appliedPurchaseCount = 0;
  let appliedIncidentalCount = 0;

  const groupMap = new Map(newGroups.map(g => [g.groupKey, g]));

  // 仕入/固都税行を (date + payee) 単位で1つの PurchaseRecord にまとめるヘルパー
  const buildPurchaseRecordsFromRows = (
    pRows: ParsedLedgerRow[],
    propertyId: string,
    idPrefix: string
  ): PurchaseRecord[] => {
    const bucketMap = new Map<string, PurchaseRecord>();

    pRows.forEach((r, idx) => {
      const seller = (r.payee || '').trim();
      const dateKey = r.date || '';
      const key = `${dateKey}__${seller}`;

      let rec = bucketMap.get(key);
      if (!rec) {
        rec = {
          id: `${idPrefix}-${Date.now()}-${idx}`,
          propertyId,
          sellerName: seller,
          sellerAddress: '',
          purchaseType: 'land',
          contractDate: dateKey || now.slice(0, 10),
          settlementDate: dateKey || undefined,
          landPurchasePrice: 0,
          buildingPurchasePrice: 0,
          buildingPurchaseTax: 0,
          fixedAssetTaxSettlementLand: 0,
          fixedAssetTaxSettlementBuilding: 0,
          fixedAssetTaxSettlementBuildingTax: 0,
          fixedAssetTaxSettlement: 0,
          memo: '',
        };
        bucketMap.set(key, rec);
      }

      if (r.entryKind === 'purchase_land') {
        rec.landPurchasePrice += r.amount;
      } else if (r.entryKind === 'purchase_building') {
        rec.buildingPurchasePrice += r.amount;
      } else if (r.entryKind === 'fixed_asset_tax_land') {
        rec.fixedAssetTaxSettlementLand = (rec.fixedAssetTaxSettlementLand || 0) + r.amount;
      } else if (r.entryKind === 'fixed_asset_tax_building') {
        rec.fixedAssetTaxSettlementBuilding = (rec.fixedAssetTaxSettlementBuilding || 0) + r.amount;
      } else if (r.entryKind === 'fixed_asset_tax_prorate') {
        const basis = getEffectiveProrateBasis(r, rows, existingProperties);
        const { landTax, buildingTax } = prorateFixedAssetTaxByPrice(
          r.amount,
          basis.landBase,
          basis.buildingBase
        );
        rec.fixedAssetTaxSettlementLand = (rec.fixedAssetTaxSettlementLand || 0) + landTax;
        rec.fixedAssetTaxSettlementBuilding =
          (rec.fixedAssetTaxSettlementBuilding || 0) + buildingTax;
      }

      rec.fixedAssetTaxSettlement =
        (rec.fixedAssetTaxSettlementLand || 0) + (rec.fixedAssetTaxSettlementBuilding || 0);

      rec.purchaseType =
        rec.landPurchasePrice > 0 && rec.buildingPurchasePrice > 0
          ? 'land_and_building'
          : rec.buildingPurchasePrice > 0
          ? 'building'
          : 'land';

      if (r.memo) {
        rec.memo = rec.memo ? `${rec.memo} / ${r.memo}` : r.memo;
      }
      appliedPurchaseCount++;
    });

    return Array.from(bucketMap.values());
  };

  // Property のサマリー項目を purchases[] から再集計するヘルパー
  const syncPropertySummaryFromPurchases = (
    prop: Property,
    purchases: PurchaseRecord[]
  ): Property => {
    const landTotal = purchases.reduce((sum, p) => sum + (p.landPurchasePrice || 0), 0);
    const bldgTotal = purchases.reduce((sum, p) => sum + (p.buildingPurchasePrice || 0), 0);
    const taxLandTotal = purchases.reduce((sum, p) => sum + (p.fixedAssetTaxSettlementLand || 0), 0);
    const taxBldgTotal = purchases.reduce(
      (sum, p) => sum + (p.fixedAssetTaxSettlementBuilding || 0),
      0
    );
    const sellerNames = Array.from(
      new Set(purchases.map(p => (p.sellerName || '').trim()).filter(Boolean))
    );
    const settlementDates = purchases
      .map(p => (p.settlementDate || '').trim())
      .filter(Boolean)
      .sort();
    const contractDates = purchases
      .map(p => (p.contractDate || '').trim())
      .filter(Boolean)
      .sort();

    const propertyType: PropertyType =
      landTotal > 0 && bldgTotal > 0
        ? 'land_and_building'
        : bldgTotal > 0
        ? 'building'
        : prop.propertyType || 'land';

    return {
      ...prop,
      purchases,
      propertyType,
      sellerName: sellerNames.length > 0 ? sellerNames.join('・') : prop.sellerName,
      landPurchasePrice: landTotal,
      buildingPurchasePrice: bldgTotal,
      fixedAssetTaxSettlementLand: taxLandTotal,
      fixedAssetTaxSettlementBuilding: taxBldgTotal,
      fixedAssetTaxSettlement: taxLandTotal + taxBldgTotal,
      contractDate: contractDates[0] || prop.contractDate || now.slice(0, 10),
      settlementDate:
        settlementDates.length > 0
          ? settlementDates[settlementDates.length - 1]
          : prop.settlementDate,
      updatedAt: now,
    };
  };

  // 1. 既存物件向けの行を物件IDごとにまとめる
  const rowsByExistingPropId = new Map<string, ParsedLedgerRow[]>();
  const rowsByNewGroupKey = new Map<string, ParsedLedgerRow[]>();

  activeRows.forEach(r => {
    if (r.targetMode === 'existing' && r.targetPropertyId) {
      const list = rowsByExistingPropId.get(r.targetPropertyId) || [];
      list.push(r);
      rowsByExistingPropId.set(r.targetPropertyId, list);
    } else {
      const key = r.newGroupKey || 'new-1';
      const list = rowsByNewGroupKey.get(key) || [];
      list.push(r);
      rowsByNewGroupKey.set(key, list);
    }
  });

  // 既存物件を更新
  const updatedExistingProperties = existingProperties.map(prop => {
    const targetRows = rowsByExistingPropId.get(prop.id);
    if (!targetRows || targetRows.length === 0) {
      return prop;
    }

    const purchaseRows = targetRows.filter(
      r =>
        r.entryKind === 'purchase_land' ||
        r.entryKind === 'purchase_building' ||
        r.entryKind === 'fixed_asset_tax_land' ||
        r.entryKind === 'fixed_asset_tax_building' ||
        r.entryKind === 'fixed_asset_tax_prorate'
    );
    const incidentalRows = targetRows.filter(r => r.entryKind === 'incidental_cost');

    let nextProp = { ...prop };

    // 仕入・固都税行を既存物件の purchases に統合
    if (purchaseRows.length > 0) {
      const existingPurchases = [...getPropertyPurchases(prop)];
      const incomingPurchases = buildPurchaseRecordsFromRows(
        purchaseRows,
        prop.id,
        `purch-ledger-${prop.code}`
      );

      incomingPurchases.forEach(inc => {
        // 既存に未入力(金額0)の初期レコードがあれば上書き統合
        const emptyIdx = existingPurchases.findIndex(
          ep =>
            (ep.landPurchasePrice || 0) === 0 &&
            (ep.buildingPurchasePrice || 0) === 0 &&
            (ep.fixedAssetTaxSettlementLand || 0) === 0 &&
            (ep.fixedAssetTaxSettlementBuilding || 0) === 0 &&
            (ep.fixedAssetTaxSettlement || 0) === 0
        );
        if (emptyIdx >= 0) {
          existingPurchases[emptyIdx] = {
            ...existingPurchases[emptyIdx],
            sellerName: inc.sellerName || existingPurchases[emptyIdx].sellerName,
            purchaseType: inc.purchaseType,
            contractDate: existingPurchases[emptyIdx].contractDate || inc.contractDate,
            settlementDate: inc.settlementDate || existingPurchases[emptyIdx].settlementDate,
            landPurchasePrice: inc.landPurchasePrice,
            buildingPurchasePrice: inc.buildingPurchasePrice,
            fixedAssetTaxSettlementLand: inc.fixedAssetTaxSettlementLand,
            fixedAssetTaxSettlementBuilding: inc.fixedAssetTaxSettlementBuilding,
            fixedAssetTaxSettlement: inc.fixedAssetTaxSettlement,
            memo: inc.memo || existingPurchases[emptyIdx].memo,
          };
          return;
        }

        // 同じ決済日・売主で、今回追加するのが固都税のみ等の場合は既存レコードに加算統合
        const sameIdx = existingPurchases.findIndex(
          ep =>
            (ep.settlementDate || '') === (inc.settlementDate || '') &&
            (ep.sellerName || '').trim() === (inc.sellerName || '').trim() &&
            ((inc.landPurchasePrice === 0 || (ep.landPurchasePrice || 0) === 0) &&
              (inc.buildingPurchasePrice === 0 || (ep.buildingPurchasePrice || 0) === 0))
        );
        if (sameIdx >= 0) {
          const ep = existingPurchases[sameIdx];
          const land = (ep.landPurchasePrice || 0) + inc.landPurchasePrice;
          const bldg = (ep.buildingPurchasePrice || 0) + inc.buildingPurchasePrice;
          const tLand = (ep.fixedAssetTaxSettlementLand || 0) + (inc.fixedAssetTaxSettlementLand || 0);
          const tBldg =
            (ep.fixedAssetTaxSettlementBuilding || 0) + (inc.fixedAssetTaxSettlementBuilding || 0);
          existingPurchases[sameIdx] = {
            ...ep,
            landPurchasePrice: land,
            buildingPurchasePrice: bldg,
            fixedAssetTaxSettlementLand: tLand,
            fixedAssetTaxSettlementBuilding: tBldg,
            fixedAssetTaxSettlement: tLand + tBldg,
            purchaseType:
              land > 0 && bldg > 0 ? 'land_and_building' : bldg > 0 ? 'building' : 'land',
          };
          return;
        }

        existingPurchases.push(inc);
      });

      nextProp = syncPropertySummaryFromPurchases(nextProp, existingPurchases);
    }

    // 付随費用行を既存物件に追加
    if (incidentalRows.length > 0) {
      const newCosts: IncidentalCost[] = incidentalRows.map((r, idx) => {
        appliedIncidentalCount++;
        return {
          id: `cost-ledger-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
          propertyId: prop.id,
          costType: r.costType || 'その他',
          payee: r.payee || '未設定',
          paymentDate: r.date || '',
          amount: r.amount,
          memo: r.memo || r.rawSummary || undefined,
        };
      });
      nextProp = {
        ...nextProp,
        incidentalCosts: [...(nextProp.incidentalCosts || []), ...newCosts],
        updatedAt: now,
      };
    }

    return nextProp;
  });

  // 2. 新規物件グループを作成
  const createdProperties: Property[] = [];
  const allPropsForCode = [...updatedExistingProperties];

  rowsByNewGroupKey.forEach((groupRows, groupKey) => {
    const groupMeta = groupMap.get(groupKey);
    const code = generateNextPropertyCode(allPropsForCode);
    const propId = `prop-ledger-${Date.now()}-${createdPropertiesCount}-${Math.random()
      .toString(36)
      .slice(2, 6)}`;

    const purchaseRows = groupRows.filter(
      r =>
        r.entryKind === 'purchase_land' ||
        r.entryKind === 'purchase_building' ||
        r.entryKind === 'fixed_asset_tax_land' ||
        r.entryKind === 'fixed_asset_tax_building' ||
        r.entryKind === 'fixed_asset_tax_prorate'
    );
    const incidentalRows = groupRows.filter(r => r.entryKind === 'incidental_cost');

    const purchases = buildPurchaseRecordsFromRows(purchaseRows, propId, `purch-ledger-${code}`);
    const incidentalCosts: IncidentalCost[] = incidentalRows.map((r, idx) => {
      appliedIncidentalCount++;
      return {
        id: `cost-ledger-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
        propertyId: propId,
        costType: r.costType || 'その他',
        payee: r.payee || '未設定',
        paymentDate: r.date || '',
        amount: r.amount,
        memo: r.memo || r.rawSummary || undefined,
      };
    });

    const earliestDate =
      groupRows
        .map(r => r.date)
        .filter(Boolean)
        .sort()[0] || now.slice(0, 10);

    const location =
      (groupMeta?.location || '').trim() ||
      groupRows.find(r => r.extractedAddress)?.extractedAddress ||
      `新規物件(${code})`;

    const baseProp: Property = {
      id: propId,
      code,
      location,
      fiscalYearId,
      sellerName: groupMeta?.sellerName || '',
      sellerAddress: '',
      propertyType: 'land',
      landCategory: '宅地',
      landArea: 0,
      contractDate: earliestDate,
      landPurchasePrice: 0,
      buildingPurchasePrice: 0,
      fixedAssetTaxSettlementLand: 0,
      fixedAssetTaxSettlementBuilding: 0,
      fixedAssetTaxSettlement: 0,
      purchases: purchases.length > 0 ? purchases : undefined,
      incidentalCosts,
      sales: [],
      notes: '会計ソフト元帳CSVより取込',
      createdAt: now,
      updatedAt: now,
    };

    const finalProp =
      purchases.length > 0 ? syncPropertySummaryFromPurchases(baseProp, purchases) : baseProp;

    createdProperties.push(finalProp);
    allPropsForCode.push(finalProp);
    createdPropertiesCount++;
  });

  return {
    updatedProperties: [...createdProperties, ...updatedExistingProperties],
    createdPropertiesCount,
    updatedPropertiesCount: rowsByExistingPropId.size,
    appliedPurchaseCount,
    appliedIncidentalCount,
  };
}
