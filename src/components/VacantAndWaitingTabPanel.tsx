import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Award,
  Briefcase,
  Building2,
  Calendar,
  Clock,
  Download,
  GraduationCap,
  Info,
  Layers,
  MapPin,
  Search,
  Trash2,
  Upload,
  UserX,
  Users
} from 'lucide-react';
import {
  COMPANIES,
  CompanyCode,
  MISSING_DATA_LABEL,
  Position,
  WaitingForPositionEntry
} from '../types';
import {
  comparePositionGrades,
  formatPositionGrade,
  matchesNormalizedSearch,
  normalizePositionGrade,
  parsePersianDateParts,
  toEnglishDigits,
  toPersianDigits
} from '../utils/formatters';
import {
  buildPostTypeNameMap,
  formatPostTypeDisplayLabel
} from '../utils/postTypeHelpers';
import {
  downloadWaitingForPositionTemplate,
  parseWaitingForPositionFile
} from '../utils/waitingForPositionParser';
import {
  clearWaitingEntriesFromDb,
  loadWaitingEntriesFromDb,
  saveWaitingEntriesToDb
} from '../utils/positionsStorage';

interface VacantAndWaitingTabPanelProps {
  positions: Position[];
  todayJalali: { year: number; month: number; day: number };
  onSelectPosition: (pos: Position) => void;
  showCompanyBreakdown: boolean;
}

const WAITING_META_KEY = 'mop_waiting_for_position_meta_v1';

const STARRED_AND_PERSONAL_CODES = new Set([
  '07',
  '08',
  '13',
  '18',
  '20',
  '22',
  '25',
  '26',
  '28'
]);

const COMPANY_ORDER: CompanyCode[] = ['HQ', 'NIOC', 'NIORDC', 'NIGC', 'NPC', 'INDEP'];

const WAITING_EMPLOYMENT_CATEGORIES = [
  'رسمی',
  'پیمانی',
  'کارگر (رسمی)',
  'قرارداد مدت معین'
] as const;

const WAITING_REPORT_DIMENSIONS = [
  { key: 'employment', label: 'رابطه استخدامی', desc: 'رسمی، پیمانی، کارگر (رسمی)، قرارداد مدت معین', icon: Briefcase },
  { key: 'age', label: 'توزیع سنی و گروه‌های سنی', desc: 'میانگین سن و هرم سنی شاغلین منتظر سمت', icon: Calendar },
  { key: 'tenure', label: 'سابقه خدمت و افق بازنشستگی', desc: 'توزیع سنوات خدمت و آستانه بازنشستگی', icon: Clock },
  { key: 'personal_grade', label: 'پایه شخصی (به‌جای پایه سمت)', desc: 'توزیع پایه شخصی و انطباق با مقررات استخدامی', icon: Award },
  { key: 'education', label: 'تحصیلات و مقطع تحصیلی', desc: 'توزیع مدرک تحصیلی، رشته و دانشگاه', icon: GraduationCap },
  { key: 'demographics', label: 'جنسیت، استان و شرایط کار', desc: 'ترکیب جمعیتی، محل خدمت و وضعیت خدمت', icon: MapPin },
  { key: 'company', label: 'تفکیک شرکت و واحد سازمانی', desc: 'توزیع در ستاد، شرکت‌های اصلی و تابعه', icon: Building2 },
  { key: 'reason', label: 'علت و سابقه انتظار سمت', desc: 'انتقال و جابجایی، بازآرایی ساختار و سایر علل', icon: Users }
] as const;

function normalizePostCode(raw?: string | null): string {
  const eng = toEnglishDigits((raw || '').trim());
  if (!eng) return '';
  const match = eng.match(/\b(\d{1,2})\b/);
  if (!match) return eng.replace(/\s+/g, '');
  return match[1].padStart(2, '0');
}

function hasActiveRequest(p: Position): boolean {
  return (
    p.requestStatus !== 'بدون درخواست' &&
    p.requestStatus !== 'عدم تائید' &&
    p.requestStatus !== 'درخواست حذف از نیاز جذب'
  );
}

function buildSortedBreakdown(values: (string | undefined)[], fallback = MISSING_DATA_LABEL) {
  const map = new Map<string, number>();
  for (const raw of values) {
    const label = (raw || '').trim() || fallback;
    map.set(label, (map.get(label) || 0) + 1);
  }
  return Array.from(map.entries())
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => {
      if (a.label === fallback && b.label !== fallback) return 1;
      if (b.label === fallback && a.label !== fallback) return -1;
      return b.count - a.count;
    });
}

export const VacantAndWaitingTabPanel: React.FC<VacantAndWaitingTabPanelProps> = ({
  positions,
  todayJalali,
  onSelectPosition,
  showCompanyBreakdown
}) => {
  const [rosterTab, setRosterTab] = useState<'vacant' | 'waiting' | 'special'>('vacant');
  const [searchQuery, setSearchQuery] = useState('');

  // Uploaded waiting-for-position dataset (persisted in IndexedDB)
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [waitingEntries, setWaitingEntries] = useState<WaitingForPositionEntry[]>([]);
  const [waitingMeta, setWaitingMeta] = useState<{ fileName: string; sheetName: string } | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadError, setUploadError] = useState('');

  useEffect(() => {
    let active = true;
    void loadWaitingEntriesFromDb().then(saved => {
      if (!active || !saved || !Array.isArray(saved) || saved.length === 0) return;
      setWaitingEntries(saved);
      try {
        const rawMeta = window.localStorage.getItem(WAITING_META_KEY);
        if (rawMeta) {
          const parsed = JSON.parse(rawMeta) as { fileName?: string; sheetName?: string };
          if (parsed.fileName) {
            setWaitingMeta({
              fileName: parsed.fileName,
              sheetName: parsed.sheetName || ''
            });
          }
        }
      } catch {
        // ignore localStorage read errors
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const handleTriggerUpload = () => {
    fileInputRef.current?.click();
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setUploadError('');
    setIsUploading(true);
    try {
      const result = await parseWaitingForPositionFile(file, todayJalali);
      setWaitingEntries(result.entries);
      const nextMeta = { fileName: file.name, sheetName: result.sheetName };
      setWaitingMeta(nextMeta);
      setRosterTab('waiting');
      await saveWaitingEntriesToDb(result.entries);
      try {
        window.localStorage.setItem(WAITING_META_KEY, JSON.stringify(nextMeta));
      } catch {
        // ignore localStorage write errors
      }
    } catch (err) {
      setUploadError(
        err instanceof Error && err.message
          ? err.message
          : 'خطا در خواندن فایل افراد منتظر سمت. لطفاً فایل اکسل معتبر (.xlsx / .xls / .csv) انتخاب کنید.'
      );
    } finally {
      setIsUploading(false);
    }
  };

  const handleClearWaitingFile = async () => {
    setWaitingEntries([]);
    setWaitingMeta(null);
    setUploadError('');
    await clearWaitingEntriesFromDb();
    try {
      window.localStorage.removeItem(WAITING_META_KEY);
    } catch {
      // ignore
    }
  };

  const postTypeNameMap = useMemo(() => buildPostTypeNameMap(positions), [positions]);

  const stats = useMemo(() => {
    const todayTotalDays = todayJalali.year * 365 + todayJalali.month * 30 + todayJalali.day;
    const totalPositions = positions.length;

    let vacantTotal = 0;
    let vacantWithReq = 0;
    let vacantWithoutReq = 0;
    let vacantBlocked = 0;
    let vacantKey = 0;

    let vacantUnder6m = 0;
    let vacant6to12m = 0;
    let vacant1to2y = 0;
    let vacantOver2y = 0;
    let vacantNoDate = 0;

    const reasonMap = new Map<string, number>();
    const familyMap = new Map<
      string,
      { code: string; name: string; total: number; vacant: number; withReq: number }
    >();
    const companyMap = new Map<
      CompanyCode,
      {
        code: CompanyCode;
        total: number;
        vacant: number;
        withReq: number;
        specialCount: number;
      }
    >();

    // Special-holding / status indicators from currently uploaded positions file
    let specialFamily56Occ = 0;
    let traineeCode02Occ = 0;
    let floatingOrAdvisorCode0304Occ = 0;
    let starredOrPersonalOcc = 0;
    let code31VeteranOcc = 0;
    let terminatedStatusOcc = 0;
    let occupiedTotal = 0;
    const postTypeOccMap = new Map<string, number>();

    const vacantList: Position[] = [];
    const specialList: { position: Position; tags: string[] }[] = [];

    for (let i = 0; i < positions.length; i += 1) {
      const p = positions[i];

      const famKey = p.jobFamilyCode || p.jobFamilyName || 'UNKNOWN';
      const famEntry = familyMap.get(famKey) || {
        code: p.jobFamilyCode || '',
        name: p.jobFamilyName || MISSING_DATA_LABEL,
        total: 0,
        vacant: 0,
        withReq: 0
      };
      famEntry.total += 1;

      const compEntry = companyMap.get(p.company) || {
        code: p.company,
        total: 0,
        vacant: 0,
        withReq: 0,
        specialCount: 0
      };
      compEntry.total += 1;

      if (p.occupancyStatus === 'بلاتصدی') {
        vacantTotal += 1;
        famEntry.vacant += 1;
        compEntry.vacant += 1;
        vacantList.push(p);

        if (hasActiveRequest(p)) {
          vacantWithReq += 1;
          famEntry.withReq += 1;
          compEntry.withReq += 1;
        } else {
          vacantWithoutReq += 1;
        }

        if (p.isOrgStructureBlocked) vacantBlocked += 1;
        if (p.isKeyPosition) vacantKey += 1;

        const reason = (p.vacantReason || '').trim();
        if (reason && reason !== MISSING_DATA_LABEL && reason !== '-' && reason !== '—') {
          reasonMap.set(reason, (reasonMap.get(reason) || 0) + 1);
        }

        const rawDate = (p.vacantDate || '').trim();
        if (rawDate) {
          const parts = parsePersianDateParts(rawDate);
          const vy = Number(toEnglishDigits(parts.year || ''));
          const vm = Number(toEnglishDigits(parts.month || ''));
          const vd = Number(toEnglishDigits(parts.day || ''));
          if (Number.isFinite(vy) && vy >= 1300 && vy <= todayJalali.year + 1) {
            const safeM = Number.isFinite(vm) && vm >= 1 && vm <= 12 ? vm : 6;
            const safeD = Number.isFinite(vd) && vd >= 1 && vd <= 31 ? vd : 15;
            const diffDays = Math.max(0, todayTotalDays - (vy * 365 + safeM * 30 + safeD));
            if (diffDays < 180) vacantUnder6m += 1;
            else if (diffDays < 365) vacant6to12m += 1;
            else if (diffDays < 730) vacant1to2y += 1;
            else vacantOver2y += 1;
          } else {
            vacantNoDate += 1;
          }
        } else {
          vacantNoDate += 1;
        }
      } else if (p.occupancyStatus === 'دارای شاغل') {
        occupiedTotal += 1;
        const tags: string[] = [];

        const famCode = (p.jobFamilyCode || '').trim();
        const famName = (p.jobFamilyName || '').trim();
        if (famCode === '56' || famName.includes('مشاغل ویژه')) {
          specialFamily56Occ += 1;
          tags.push('مشاغل ویژه (۵۶)');
        }

        const pCode = normalizePostCode(p.postType);
        if (pCode) {
          postTypeOccMap.set(pCode, (postTypeOccMap.get(pCode) || 0) + 1);
          if (pCode === '02') {
            traineeCode02Occ += 1;
            tags.push('کارآموز (۰۲)');
          } else if (pCode === '03' || pCode === '04') {
            floatingOrAdvisorCode0304Occ += 1;
            tags.push(pCode === '03' ? 'مشاور (۰۳)' : 'کارشناس شناور (۰۴)');
          } else if (pCode === '31') {
            code31VeteranOcc += 1;
            tags.push('ایثارگری (۳۱)');
          } else if (STARRED_AND_PERSONAL_CODES.has(pCode)) {
            starredOrPersonalOcc += 1;
            tags.push(`ستاره‌دار (${toPersianDigits(pCode)})`);
          }
        }

        if ((p.occupantServiceStatus || '').trim() === 'خاتمه خدمت') {
          terminatedStatusOcc += 1;
          tags.push('خاتمه خدمت');
        }

        if (tags.length > 0) {
          compEntry.specialCount += 1;
          specialList.push({ position: p, tags });
        }
      }

      familyMap.set(famKey, famEntry);
      companyMap.set(p.company, compEntry);
    }

    const familyRows = Array.from(familyMap.values())
      .filter(f => f.vacant > 0)
      .map(f => ({
        ...f,
        vacantPct: f.total > 0 ? Math.round((f.vacant / f.total) * 1000) / 10 : 0
      }))
      .sort((a, b) => b.vacant - a.vacant || b.vacantPct - a.vacantPct);

    const companyRows = COMPANY_ORDER.map(c => companyMap.get(c))
      .filter((r): r is NonNullable<typeof r> => Boolean(r && r.total > 0));

    const topReasons = Array.from(reasonMap.entries())
      .map(([reason, count]) => ({ reason, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 8);

    const postTypeRows = Array.from(postTypeOccMap.entries())
      .map(([code, count]) => ({
        code,
        label: formatPostTypeDisplayLabel(code, postTypeNameMap.get(code) || ''),
        count
      }))
      .sort((a, b) => b.count - a.count);

    const hasValidDates = vacantUnder6m + vacant6to12m + vacant1to2y + vacantOver2y > 0;

    return {
      totalPositions,
      occupiedTotal,
      vacantTotal,
      vacantPct: totalPositions > 0 ? Math.round((vacantTotal / totalPositions) * 1000) / 10 : 0,
      vacantWithReq,
      vacantWithReqPct: vacantTotal > 0 ? Math.round((vacantWithReq / vacantTotal) * 100) : 0,
      vacantWithoutReq,
      vacantWithoutReqPct: vacantTotal > 0 ? Math.round((vacantWithoutReq / vacantTotal) * 100) : 0,
      vacantBlocked,
      vacantKey,
      durationRows: [
        { key: 'u6m', label: 'کمتر از ۶ ماه', count: vacantUnder6m },
        { key: '6to12', label: '۶ تا ۱۲ ماه', count: vacant6to12m },
        { key: '1to2y', label: '۱ تا ۲ سال', count: vacant1to2y },
        { key: 'o2y', label: 'بیش از ۲ سال', count: vacantOver2y },
        { key: 'none', label: 'فاقد تاریخ', count: vacantNoDate }
      ],
      hasValidDates,
      topReasons,
      familyRows,
      companyRows,
      specialFamily56Occ,
      traineeCode02Occ,
      floatingOrAdvisorCode0304Occ,
      starredOrPersonalOcc,
      code31VeteranOcc,
      terminatedStatusOcc,
      postTypeRows,
      vacantList,
      specialList
    };
  }, [positions, todayJalali, postTypeNameMap]);

  // Analytics computed strictly from uploaded waiting-for-position file (NO position grade)
  const waitingStats = useMemo(() => {
    const total = waitingEntries.length;
    if (total === 0) return null;

    let ageSum = 0;
    let ageCount = 0;
    let tenureSum = 0;
    let tenureCount = 0;
    let nearRet2y = 0;
    let ret2to5y = 0;
    let ret5to10y = 0;
    let retOver10y = 0;

    const ageBuckets = { u30: 0, a30_39: 0, a40_49: 0, a50_59: 0, a60p: 0 };
    const tenureBuckets = { u5: 0, t5_10: 0, t10_20: 0, t20_30: 0, t30p: 0 };

    const gradeMap = new Map<string, number>();

    for (const e of waitingEntries) {
      if (e.age !== undefined && Number.isFinite(e.age)) {
        ageSum += e.age;
        ageCount += 1;
        if (e.age < 30) ageBuckets.u30 += 1;
        else if (e.age < 40) ageBuckets.a30_39 += 1;
        else if (e.age < 50) ageBuckets.a40_49 += 1;
        else if (e.age < 60) ageBuckets.a50_59 += 1;
        else ageBuckets.a60p += 1;
      }

      if (e.tenureYears !== undefined && Number.isFinite(e.tenureYears)) {
        tenureSum += e.tenureYears;
        tenureCount += 1;
        if (e.tenureYears < 5) tenureBuckets.u5 += 1;
        else if (e.tenureYears < 10) tenureBuckets.t5_10 += 1;
        else if (e.tenureYears < 20) tenureBuckets.t10_20 += 1;
        else if (e.tenureYears < 30) tenureBuckets.t20_30 += 1;
        else tenureBuckets.t30p += 1;
      }

      if (e.yearsToRetirement !== undefined && Number.isFinite(e.yearsToRetirement)) {
        if (e.yearsToRetirement <= 2) nearRet2y += 1;
        else if (e.yearsToRetirement <= 5) ret2to5y += 1;
        else if (e.yearsToRetirement <= 10) ret5to10y += 1;
        else retOver10y += 1;
      }

      const pg = normalizePositionGrade(e.personalGrade) || 'فاقد پایه شخصی';
      gradeMap.set(pg, (gradeMap.get(pg) || 0) + 1);
    }

    const personalGrades = Array.from(gradeMap.entries())
      .map(([grade, count]) => ({ grade, count }))
      .sort((a, b) => {
        if (a.grade === 'فاقد پایه شخصی') return 1;
        if (b.grade === 'فاقد پایه شخصی') return -1;
        return comparePositionGrades(a.grade, b.grade);
      });

    return {
      total,
      avgAge: ageCount > 0 ? Math.round((ageSum / ageCount) * 10) / 10 : null,
      avgTenure: tenureCount > 0 ? Math.round((tenureSum / tenureCount) * 10) / 10 : null,
      hasRetHorizon: nearRet2y + ret2to5y + ret5to10y + retOver10y > 0,
      nearRet2y,
      ret2to5y,
      ret5to10y,
      retOver10y,
      ageRows: [
        { key: 'u30', label: 'زیر ۳۰ سال', count: ageBuckets.u30 },
        { key: '30', label: '۳۰ تا ۳۹', count: ageBuckets.a30_39 },
        { key: '40', label: '۴۰ تا ۴۹', count: ageBuckets.a40_49 },
        { key: '50', label: '۵۰ تا ۵۹', count: ageBuckets.a50_59 },
        { key: '60', label: '۶۰+ سال', count: ageBuckets.a60p }
      ],
      tenureRows: [
        { key: 'u5', label: 'زیر ۵ سال', count: tenureBuckets.u5 },
        { key: '5', label: '۵ تا ۱۰', count: tenureBuckets.t5_10 },
        { key: '10', label: '۱۰ تا ۲۰', count: tenureBuckets.t10_20 },
        { key: '20', label: '۲۰ تا ۳۰', count: tenureBuckets.t20_30 },
        { key: '30', label: '۳۰+ سال', count: tenureBuckets.t30p }
      ],
      employmentTypes: buildSortedBreakdown(waitingEntries.map(e => e.employmentType)),
      degrees: buildSortedBreakdown(waitingEntries.map(e => e.degree)),
      genders: buildSortedBreakdown(waitingEntries.map(e => e.gender)),
      workConditions: buildSortedBreakdown(waitingEntries.map(e => e.workCondition)),
      provinces: buildSortedBreakdown(waitingEntries.map(e => e.province)).slice(0, 8),
      companies: buildSortedBreakdown(
        waitingEntries.map(e => (e.company ? COMPANIES[e.company].name : e.companyName))
      ),
      reasons: buildSortedBreakdown(waitingEntries.map(e => e.waitingReason)).slice(0, 8),
      personalGrades,
      hasAgeData: ageCount > 0,
      hasTenureData: tenureCount > 0
    };
  }, [waitingEntries]);

  const filteredVacantRows = useMemo(() => {
    const q = searchQuery.trim();
    const list = q
      ? stats.vacantList.filter(
          p =>
            matchesNormalizedSearch(p.title, q) ||
            matchesNormalizedSearch(p.positionNumber, q) ||
            matchesNormalizedSearch(p.jobFamilyName || '', q) ||
            matchesNormalizedSearch(p.department || '', q) ||
            matchesNormalizedSearch(p.vacantReason || '', q)
        )
      : stats.vacantList;
    return list.slice(0, 60);
  }, [stats.vacantList, searchQuery]);

  const filteredWaitingUploadedRows = useMemo(() => {
    const q = searchQuery.trim();
    const list = q
      ? waitingEntries.filter(
          e =>
            matchesNormalizedSearch(e.fullName || '', q) ||
            matchesNormalizedSearch(e.personnelCode || '', q) ||
            matchesNormalizedSearch(e.employmentType || '', q) ||
            matchesNormalizedSearch(e.degree || '', q) ||
            matchesNormalizedSearch(e.companyName || (e.company ? COMPANIES[e.company].name : ''), q) ||
            matchesNormalizedSearch(e.waitingReason || '', q)
        )
      : waitingEntries;
    return list.slice(0, 60);
  }, [waitingEntries, searchQuery]);

  const filteredSpecialRows = useMemo(() => {
    const q = searchQuery.trim();
    const list = q
      ? stats.specialList.filter(
          ({ position: p, tags }) =>
            matchesNormalizedSearch(p.title, q) ||
            matchesNormalizedSearch(p.positionNumber, q) ||
            matchesNormalizedSearch(p.occupantName || '', q) ||
            matchesNormalizedSearch(p.occupantPersonnelCode || '', q) ||
            matchesNormalizedSearch(p.jobFamilyName || '', q) ||
            tags.some(t => matchesNormalizedSearch(t, q))
        )
      : stats.specialList;
    return list.slice(0, 60);
  }, [stats.specialList, searchQuery]);

  return (
    <>
      <input
        ref={fileInputRef}
        type="file"
        accept=".xlsx,.xls,.csv"
        onChange={handleFileChange}
        className="hidden"
      />

      {/* 1. Executive Summary Cards */}
      <div className="lg:col-span-2 grid grid-cols-2 xl:grid-cols-4 gap-3.5">
        <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs p-4 space-y-1.5">
          <div className="text-[11px] font-bold text-slate-500">کل سمت‌های بلاتصدی</div>
          <div className="flex items-baseline gap-2">
            <span className="text-2xl font-vazir-fd tabular-nums font-extrabold text-rose-700">
              {toPersianDigits(stats.vacantTotal)}
            </span>
            <span className="text-[11px] font-vazir-fd font-bold px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-200/70">
              {toPersianDigits(stats.vacantPct)}٪
            </span>
          </div>
          <div className="text-[10.5px] text-slate-500 font-vazir-fd">
            از مجموع {toPersianDigits(stats.totalPositions)} سمت سازمانی
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs p-4 space-y-1.5">
          <div className="text-[11px] font-bold text-slate-500">دارای درخواست فعال جذب</div>
          <div className="flex items-baseline gap-2">
            <span className="text-2xl font-vazir-fd tabular-nums font-extrabold text-indigo-700">
              {toPersianDigits(stats.vacantWithReq)}
            </span>
            <span className="text-[11px] font-vazir-fd font-bold px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200/70">
              {toPersianDigits(stats.vacantWithReqPct)}٪
            </span>
          </div>
          <div className="text-[10.5px] text-slate-500">سهم از سمت‌های بلاتصدی</div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs p-4 space-y-1.5">
          <div className="text-[11px] font-bold text-slate-500">فاقد درخواست جذب</div>
          <div className="flex items-baseline gap-2">
            <span className="text-2xl font-vazir-fd tabular-nums font-extrabold text-amber-700">
              {toPersianDigits(stats.vacantWithoutReq)}
            </span>
            <span className="text-[11px] font-vazir-fd font-bold px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200/70">
              {toPersianDigits(stats.vacantWithoutReqPct)}٪
            </span>
          </div>
          <div className="text-[10.5px] text-slate-500 font-vazir-fd">
            بلوکه ساختار: {toPersianDigits(stats.vacantBlocked)} · کلیدی: {toPersianDigits(stats.vacantKey)}
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs p-4 space-y-1.5">
          <div className="text-[11px] font-bold text-slate-500">افراد منتظر سمت (فایل مجزا)</div>
          {waitingStats ? (
            <>
              <div className="flex items-baseline gap-2">
                <span className="text-2xl font-vazir-fd tabular-nums font-extrabold text-violet-700">
                  {toPersianDigits(waitingStats.total)}
                </span>
                <span className="text-[11px] font-vazir-fd font-semibold text-slate-500">نفر</span>
              </div>
              <div className="text-[10.5px] text-slate-500 font-vazir-fd truncate">
                {waitingMeta?.fileName ? `فایل: ${waitingMeta.fileName}` : 'بارگذاری‌شده'}
              </div>
            </>
          ) : (
            <>
              <div className="flex items-baseline gap-2">
                <span className="text-base font-extrabold text-violet-700">منتظر بارگذاری</span>
              </div>
              <div className="text-[10.5px] text-slate-500 font-vazir-fd">
                همه شاخص‌های شاغلین به‌جز پایه سمت · ویژه: {toPersianDigits(stats.specialList.length)}
              </div>
            </>
          )}
        </div>
      </div>

      {/* 2. Left Column: Vacant Positions Analysis */}
      <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200/90 shadow-sm space-y-4 flex flex-col">
        <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-slate-100">
          <h3 className="text-xs sm:text-sm font-bold text-slate-800 flex items-center gap-2">
            <Briefcase className="w-4 h-4 text-rose-600 shrink-0" />
            <span>الف) تحلیل وضعیت سمت‌های بلاتصدی</span>
          </h3>
          <span className="text-[11px] font-vazir-fd px-2 py-0.5 rounded-md bg-rose-50 text-rose-800 border border-rose-200 font-semibold">
            {toPersianDigits(stats.vacantTotal)} سمت
          </span>
        </div>

        {/* Vacancy Age / Duration */}
        {stats.hasValidDates && (
          <div className="space-y-2">
            <div className="text-[11px] font-bold text-slate-700 flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5 text-slate-500" />
              <span>قدمت بلاتصدی (بر اساس تاریخ خالی شدن سمت)</span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-center font-vazir-fd tabular-nums">
              {stats.durationRows.map(d => (
                <div
                  key={d.key}
                  className="rounded-xl bg-slate-50 border border-slate-200/80 px-2 py-2"
                >
                  <div className="text-[10px] text-slate-500 font-semibold">{d.label}</div>
                  <div className="text-sm font-extrabold text-slate-900 mt-0.5">
                    {toPersianDigits(d.count)}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Recorded Vacancy Reasons */}
        {stats.topReasons.length > 0 && (
          <div className="space-y-2 pt-2 border-t border-slate-100">
            <div className="text-[11px] font-bold text-slate-700">علت‌های ثبت‌شده بلاسمتی</div>
            <div className="flex flex-wrap gap-1.5 text-[11px] font-vazir-fd">
              {stats.topReasons.map(r => (
                <span
                  key={r.reason}
                  className="px-2.5 py-1 rounded-lg bg-slate-50 border border-slate-200 text-slate-700"
                >
                  {r.reason}: <strong className="text-slate-900">{toPersianDigits(r.count)}</strong>
                </span>
              ))}
            </div>
          </div>
        )}

        {/* Job Family Vacancy Table */}
        <div className="space-y-2 pt-2 border-t border-slate-100">
          <div className="text-[11px] font-bold text-slate-700 flex items-center gap-1.5">
            <Layers className="w-3.5 h-3.5 text-rose-600" />
            <span>توزیع سمت‌های بلاتصدی به تفکیک خانواده شغلی</span>
          </div>
          {stats.familyRows.length === 0 ? (
            <div className="py-6 text-center text-xs text-slate-400">
              در این برش سمت بلاتصدی ثبت نشده است.
            </div>
          ) : (
            <div className="rounded-xl border border-slate-200 overflow-hidden max-h-72 overflow-y-auto">
              <table className="w-full text-right text-xs border-collapse font-vazir-fd tabular-nums">
                <thead className="sticky top-0 bg-slate-100 text-[11px] font-bold text-slate-700 border-b border-slate-200">
                  <tr>
                    <th className="py-2 px-3">خانواده شغلی</th>
                    <th className="py-2 px-2 text-center whitespace-nowrap">کل سمت</th>
                    <th className="py-2 px-2 text-center whitespace-nowrap">بلاتصدی</th>
                    <th className="py-2 px-2 text-center whitespace-nowrap">درصد</th>
                    <th className="py-2 px-2 text-center whitespace-nowrap">با درخواست</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {stats.familyRows.map(f => (
                    <tr key={f.code || f.name} className="hover:bg-slate-50/90">
                      <td className="py-2 px-3 font-semibold text-slate-800">{f.name}</td>
                      <td className="py-2 px-2 text-center text-slate-600">{toPersianDigits(f.total)}</td>
                      <td className="py-2 px-2 text-center font-bold text-rose-700">{toPersianDigits(f.vacant)}</td>
                      <td className="py-2 px-2 text-center">
                        <span className="inline-block px-1.5 py-0.5 rounded bg-rose-50 text-rose-800 border border-rose-200/70 text-[10.5px] font-bold">
                          {toPersianDigits(f.vacantPct)}٪
                        </span>
                      </td>
                      <td className="py-2 px-2 text-center text-indigo-700 font-semibold">{toPersianDigits(f.withReq)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* 3. Right Column: Waiting-for-Position Upload & Analytics + Special Post Occupants */}
      <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200/90 shadow-sm space-y-4 flex flex-col">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-100">
          <h3 className="text-xs sm:text-sm font-bold text-slate-800 flex items-center gap-2">
            <UserX className="w-4 h-4 text-violet-600 shrink-0" />
            <span>ب) افراد منتظر سمت و سمت‌های ویژه</span>
          </h3>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleTriggerUpload}
              disabled={isUploading}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-violet-600 hover:bg-violet-700 disabled:opacity-60 text-white text-[11px] font-bold transition-colors cursor-pointer whitespace-nowrap"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>
                {isUploading
                  ? 'در حال پردازش...'
                  : waitingStats
                  ? 'جایگزینی فایل اکسل'
                  : 'بارگذاری اکسل منتظر سمت'}
              </span>
            </button>
            <button
              type="button"
              onClick={downloadWaitingForPositionTemplate}
              title="دانلود قالب استاندارد اکسل افراد منتظر سمت"
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200/80 text-slate-700 text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>قالب اکسل</span>
            </button>
            {waitingStats && (
              <button
                type="button"
                onClick={handleClearWaitingFile}
                title="حذف فایل بارگذاری‌شده"
                className="inline-flex items-center justify-center p-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 transition-colors cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {uploadError && (
          <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-[11px] flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{uploadError}</span>
          </div>
        )}

        {!waitingStats ? (
          /* Awaiting upload state with reporting dimensions */
          <div className="rounded-xl bg-violet-50/60 border border-violet-200/80 p-3.5 space-y-3">
            <div className="space-y-1">
              <div className="text-[12px] font-bold text-violet-950 flex items-center gap-1.5">
                <Upload className="w-3.5 h-3.5 text-violet-700 shrink-0" />
                <span>فایل اطلاعات افراد منتظر سمت هنوز بارگذاری نشده است</span>
              </div>
              <p className="text-[11px] text-violet-950/85 leading-relaxed">
                از دکمه <strong>«بارگذاری اکسل منتظر سمت»</strong> در بالای همین بخش استفاده کنید تا فایل اکسل مجزای این افراد (شامل{' '}
                <strong>{WAITING_EMPLOYMENT_CATEGORIES.join('، ')}</strong>) بارگذاری و در مرورگر ذخیره شود. پس از بارگذاری، کلیه گزارش‌های توزیع شاغلین (به‌جز <strong>پایه سمت</strong>) به‌صورت خودکار محاسبه و نمایش داده می‌شود.
              </p>
            </div>

            <div className="space-y-1.5 pt-2 border-t border-violet-200/70">
              <div className="text-[11px] font-bold text-violet-900">
                شاخص‌ها و گزارش‌هایی که پس از بارگذاری نمایش داده می‌شود:
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {WAITING_REPORT_DIMENSIONS.map(dim => {
                  const DimIcon = dim.icon;
                  return (
                    <div
                      key={dim.key}
                      className="rounded-lg bg-white border border-violet-200/70 px-2.5 py-2 flex items-start gap-2"
                    >
                      <DimIcon className="w-3.5 h-3.5 text-violet-600 shrink-0 mt-0.5" />
                      <div className="min-w-0">
                        <div className="text-[11px] font-bold text-slate-800 leading-snug">
                          {dim.label}
                        </div>
                        <div className="text-[10px] text-slate-500 leading-snug mt-0.5">
                          {dim.desc}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="flex items-start gap-2 text-[10.5px] text-violet-900 bg-white/80 border border-violet-200/60 rounded-lg px-2.5 py-2 leading-relaxed">
              <Info className="w-3.5 h-3.5 text-violet-700 shrink-0 mt-0.5" />
              <span>
                ستون‌های فایل اکسل شما به‌صورت هوشمند شناسایی می‌شود (فقط به این ترتیب نیاز نیست). در صورت تمایل می‌توانید از دکمه <strong>«قالب اکسل»</strong> نمونه استاندارد را دریافت کنید.
              </span>
            </div>
          </div>
        ) : (
          /* Live analytics from uploaded waiting-for-position file */
          <div className="rounded-xl bg-violet-50/50 border border-violet-200/80 p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-violet-200/70">
              <div className="text-[11.5px] font-bold text-violet-950">
                تحلیل داده‌های بارگذاری‌شده افراد منتظر سمت ({toPersianDigits(waitingStats.total)} نفر)
              </div>
              {waitingMeta && (
                <span className="text-[10px] font-semibold text-violet-800 bg-white border border-violet-200 rounded px-2 py-0.5 truncate max-w-[200px]">
                  {waitingMeta.fileName}
                </span>
              )}
            </div>

            {/* Key stats row */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center font-vazir-fd tabular-nums">
              <div className="rounded-lg bg-white border border-violet-200/70 px-2 py-2">
                <div className="text-[10px] text-slate-500 font-semibold">تعداد کل</div>
                <div className="text-sm font-extrabold text-violet-800 mt-0.5">
                  {toPersianDigits(waitingStats.total)}
                </div>
              </div>
              <div className="rounded-lg bg-white border border-violet-200/70 px-2 py-2">
                <div className="text-[10px] text-slate-500 font-semibold">میانگین سن</div>
                <div className="text-sm font-extrabold text-slate-900 mt-0.5">
                  {waitingStats.avgAge !== null ? `${toPersianDigits(waitingStats.avgAge)} سال` : '—'}
                </div>
              </div>
              <div className="rounded-lg bg-white border border-violet-200/70 px-2 py-2">
                <div className="text-[10px] text-slate-500 font-semibold">میانگین سابقه</div>
                <div className="text-sm font-extrabold text-slate-900 mt-0.5">
                  {waitingStats.avgTenure !== null ? `${toPersianDigits(waitingStats.avgTenure)} سال` : '—'}
                </div>
              </div>
              <div className="rounded-lg bg-white border border-violet-200/70 px-2 py-2">
                <div className="text-[10px] text-slate-500 font-semibold">آستانه بازنشستگی</div>
                <div className="text-sm font-extrabold text-rose-700 mt-0.5">
                  {waitingStats.hasRetHorizon ? `${toPersianDigits(waitingStats.nearRet2y)} نفر` : '—'}
                </div>
              </div>
            </div>

            {/* Employment Type & Gender */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div className="rounded-lg bg-white border border-violet-200/70 p-2.5 space-y-1.5">
                <div className="text-[10.5px] font-bold text-slate-700">توزیع رابطه استخدامی</div>
                <div className="flex flex-wrap gap-1 text-[10.5px] font-vazir-fd">
                  {waitingStats.employmentTypes.map(item => (
                    <span
                      key={item.label}
                      className="px-2 py-0.5 rounded bg-violet-50 border border-violet-200/70 text-violet-900"
                    >
                      {item.label}: <strong>{toPersianDigits(item.count)}</strong>
                    </span>
                  ))}
                </div>
              </div>

              <div className="rounded-lg bg-white border border-violet-200/70 p-2.5 space-y-1.5">
                <div className="text-[10.5px] font-bold text-slate-700">جنسیت و شرایط کار</div>
                <div className="flex flex-wrap gap-1 text-[10.5px] font-vazir-fd">
                  {waitingStats.genders.map(item => (
                    <span
                      key={`g-${item.label}`}
                      className="px-2 py-0.5 rounded bg-sky-50 border border-sky-200/70 text-sky-900"
                    >
                      {item.label}: <strong>{toPersianDigits(item.count)}</strong>
                    </span>
                  ))}
                  {waitingStats.workConditions.slice(0, 3).map(item => (
                    <span
                      key={`w-${item.label}`}
                      className="px-2 py-0.5 rounded bg-slate-50 border border-slate-200 text-slate-700"
                    >
                      {item.label}: <strong>{toPersianDigits(item.count)}</strong>
                    </span>
                  ))}
                </div>
              </div>
            </div>

            {/* Age & Tenure buckets */}
            {(waitingStats.hasAgeData || waitingStats.hasTenureData) && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 font-vazir-fd tabular-nums">
                {waitingStats.hasAgeData && (
                  <div className="rounded-lg bg-white border border-violet-200/70 p-2.5 space-y-1.5">
                    <div className="text-[10.5px] font-bold text-slate-700">گروه‌های سنی</div>
                    <div className="grid grid-cols-5 gap-1 text-center">
                      {waitingStats.ageRows.map(a => (
                        <div key={a.key} className="rounded bg-slate-50 py-1 px-0.5">
                          <div className="text-[9.5px] text-slate-500">{a.label}</div>
                          <div className="text-xs font-extrabold text-slate-800">{toPersianDigits(a.count)}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                {waitingStats.hasTenureData && (
                  <div className="rounded-lg bg-white border border-violet-200/70 p-2.5 space-y-1.5">
                    <div className="text-[10.5px] font-bold text-slate-700">سابقه خدمت (سال)</div>
                    <div className="grid grid-cols-5 gap-1 text-center">
                      {waitingStats.tenureRows.map(t => (
                        <div key={t.key} className="rounded bg-slate-50 py-1 px-0.5">
                          <div className="text-[9.5px] text-slate-500">{t.label}</div>
                          <div className="text-xs font-extrabold text-slate-800">{toPersianDigits(t.count)}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Personal Grade & Education */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div className="rounded-lg bg-white border border-violet-200/70 p-2.5 space-y-1.5">
                <div className="text-[10.5px] font-bold text-slate-700">
                  توزیع پایه شخصی (بدون پایه سمت)
                </div>
                <div className="flex flex-wrap gap-1 text-[10.5px] font-vazir-fd">
                  {waitingStats.personalGrades.map(g => (
                    <span
                      key={g.grade}
                      className="px-2 py-0.5 rounded bg-amber-50 border border-amber-200/70 text-amber-900"
                    >
                      {g.grade === 'فاقد پایه شخصی' ? g.grade : `پایه ${formatPositionGrade(g.grade)}`}:{' '}
                      <strong>{toPersianDigits(g.count)}</strong>
                    </span>
                  ))}
                </div>
              </div>

              <div className="rounded-lg bg-white border border-violet-200/70 p-2.5 space-y-1.5">
                <div className="text-[10.5px] font-bold text-slate-700">توزیع مدرک تحصیلی</div>
                <div className="flex flex-wrap gap-1 text-[10.5px] font-vazir-fd">
                  {waitingStats.degrees.map(d => (
                    <span
                      key={d.label}
                      className="px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200/70 text-emerald-900"
                    >
                      {d.label}: <strong>{toPersianDigits(d.count)}</strong>
                    </span>
                  ))}
                </div>
              </div>
            </div>

            {/* Companies, Provinces & Waiting Reasons */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div className="rounded-lg bg-white border border-violet-200/70 p-2.5 space-y-1.5">
                <div className="text-[10.5px] font-bold text-slate-700">شرکت‌ها و استان‌های محل خدمت</div>
                <div className="flex flex-wrap gap-1 text-[10.5px] font-vazir-fd">
                  {waitingStats.companies.slice(0, 6).map(c => (
                    <span
                      key={`c-${c.label}`}
                      className="px-2 py-0.5 rounded bg-slate-100 border border-slate-200 text-slate-800"
                    >
                      {c.label}: <strong>{toPersianDigits(c.count)}</strong>
                    </span>
                  ))}
                  {waitingStats.provinces.slice(0, 4).map(p => (
                    <span
                      key={`p-${p.label}`}
                      className="px-2 py-0.5 rounded bg-indigo-50 border border-indigo-200/70 text-indigo-900"
                    >
                      {p.label}: <strong>{toPersianDigits(p.count)}</strong>
                    </span>
                  ))}
                </div>
              </div>

              <div className="rounded-lg bg-white border border-violet-200/70 p-2.5 space-y-1.5">
                <div className="text-[10.5px] font-bold text-slate-700">علت‌های انتظار سمت</div>
                <div className="flex flex-wrap gap-1 text-[10.5px] font-vazir-fd">
                  {waitingStats.reasons.map(r => (
                    <span
                      key={r.label}
                      className="px-2 py-0.5 rounded bg-rose-50 border border-rose-200/70 text-rose-900"
                    >
                      {r.label}: <strong>{toPersianDigits(r.count)}</strong>
                    </span>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Special post & service status indicators */}
        <div className="space-y-2 pt-1 border-t border-slate-100">
          <div className="flex items-center justify-between text-[11px] font-bold text-slate-700">
            <span>شاخص‌های سمت‌های ویژه / وضعیت خدمت (از فایل فعلی سمت‌ها)</span>
            <span className="font-vazir-fd text-slate-500 font-semibold">
              {toPersianDigits(stats.specialList.length)} نفر
            </span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-center">
            <div className="rounded-xl bg-purple-50/70 border border-purple-100 p-2.5">
              <div className="text-[10.5px] text-purple-900 font-bold">مشاغل ویژه (کد ۵۶)</div>
              <div className="text-lg font-extrabold font-vazir-fd text-purple-800 mt-0.5">
                {toPersianDigits(stats.specialFamily56Occ)}
              </div>
            </div>
            <div className="rounded-xl bg-sky-50/70 border border-sky-100 p-2.5">
              <div className="text-[10.5px] text-sky-900 font-bold">کارآموز (کد ۰۲)</div>
              <div className="text-lg font-extrabold font-vazir-fd text-sky-800 mt-0.5">
                {toPersianDigits(stats.traineeCode02Occ)}
              </div>
            </div>
            <div className="rounded-xl bg-indigo-50/70 border border-indigo-100 p-2.5">
              <div className="text-[10.5px] text-indigo-900 font-bold">مشاور / شناور (۰۳ و ۰۴)</div>
              <div className="text-lg font-extrabold font-vazir-fd text-indigo-800 mt-0.5">
                {toPersianDigits(stats.floatingOrAdvisorCode0304Occ)}
              </div>
            </div>
            <div className="rounded-xl bg-amber-50/70 border border-amber-100 p-2.5">
              <div className="text-[10.5px] text-amber-900 font-bold">ستاره‌دار / قائم‌به‌شخص</div>
              <div className="text-lg font-extrabold font-vazir-fd text-amber-800 mt-0.5">
                {toPersianDigits(stats.starredOrPersonalOcc)}
              </div>
            </div>
            <div className="rounded-xl bg-emerald-50/70 border border-emerald-100 p-2.5">
              <div className="text-[10.5px] text-emerald-900 font-bold">ایثارگری (کد ۳۱)</div>
              <div className="text-lg font-extrabold font-vazir-fd text-emerald-800 mt-0.5">
                {toPersianDigits(stats.code31VeteranOcc)}
              </div>
            </div>
            <div className="rounded-xl bg-rose-50/70 border border-rose-100 p-2.5">
              <div className="text-[10.5px] text-rose-900 font-bold">وضعیت خاتمه خدمت</div>
              <div className="text-lg font-extrabold font-vazir-fd text-rose-800 mt-0.5">
                {toPersianDigits(stats.terminatedStatusOcc)}
              </div>
            </div>
          </div>
        </div>

        {/* Post Type Breakdown */}
        <div className="space-y-2 pt-2 border-t border-slate-100">
          <div className="text-[11px] font-bold text-slate-700">
            توزیع شاغلین در کدهای نوع سمت ثبت‌شده
          </div>
          {stats.postTypeRows.length === 0 ? (
            <div className="py-4 text-center text-xs text-slate-400">
              کد نوع سمتی برای شاغلین این برش ثبت نشده است.
            </div>
          ) : (
            <div className="rounded-xl border border-slate-200 overflow-hidden max-h-56 overflow-y-auto">
              <table className="w-full text-right text-xs border-collapse font-vazir-fd tabular-nums">
                <thead className="sticky top-0 bg-slate-100 text-[11px] font-bold text-slate-700 border-b border-slate-200">
                  <tr>
                    <th className="py-2 px-3">کد و عنوان نوع سمت</th>
                    <th className="py-2 px-3 text-center whitespace-nowrap">تعداد شاغل</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {stats.postTypeRows.map(pt => (
                    <tr key={pt.code} className="hover:bg-slate-50/90">
                      <td className="py-2 px-3 font-semibold text-slate-800">{pt.label}</td>
                      <td className="py-2 px-3 text-center font-bold text-violet-700">
                        {toPersianDigits(pt.count)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* 4. Company Breakdown Table (when viewing multiple companies) */}
      {showCompanyBreakdown && stats.companyRows.length > 1 && (
        <div className="lg:col-span-2 bg-white p-4 sm:p-5 rounded-2xl border border-slate-200/90 shadow-sm space-y-3">
          <h3 className="text-xs sm:text-sm font-bold text-slate-800 flex items-center gap-2 pb-2.5 border-b border-slate-100">
            <Building2 className="w-4 h-4 text-slate-600 shrink-0" />
            <span>تفکیک سمت‌های بلاتصدی و سمت‌های ویژه بر اساس شرکت اصلی</span>
          </h3>
          <div className="rounded-xl border border-slate-200 overflow-x-auto">
            <table className="w-full text-right text-xs border-collapse font-vazir-fd tabular-nums">
              <thead className="bg-slate-100 text-[11px] font-bold text-slate-700 border-b border-slate-200">
                <tr>
                  <th className="py-2.5 px-3">شرکت / ستاد</th>
                  <th className="py-2.5 px-2.5 text-center">کل سمت‌ها</th>
                  <th className="py-2.5 px-2.5 text-center">بلاتصدی</th>
                  <th className="py-2.5 px-2.5 text-center">درصد بلاتصدی</th>
                  <th className="py-2.5 px-2.5 text-center">دارای درخواست جذب</th>
                  <th className="py-2.5 px-2.5 text-center">سمت‌های ویژه</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {stats.companyRows.map(row => (
                  <tr key={row.code} className="hover:bg-slate-50/90">
                    <td className="py-2 px-3 font-bold text-slate-800">{COMPANIES[row.code].name}</td>
                    <td className="py-2 px-2.5 text-center text-slate-700">{toPersianDigits(row.total)}</td>
                    <td className="py-2 px-2.5 text-center font-bold text-rose-700">{toPersianDigits(row.vacant)}</td>
                    <td className="py-2 px-2.5 text-center text-rose-700 font-semibold">
                      {toPersianDigits(row.total > 0 ? Math.round((row.vacant / row.total) * 1000) / 10 : 0)}٪
                    </td>
                    <td className="py-2 px-2.5 text-center text-indigo-700 font-semibold">{toPersianDigits(row.withReq)}</td>
                    <td className="py-2 px-2.5 text-center text-purple-700 font-semibold">{toPersianDigits(row.specialCount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 5. Interactive Roster List */}
      <div className="lg:col-span-2 bg-white p-4 sm:p-5 rounded-2xl border border-slate-200/90 shadow-sm space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pb-2.5 border-b border-slate-100">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setRosterTab('vacant')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-colors cursor-pointer ${
                rosterTab === 'vacant'
                  ? 'bg-rose-600 text-white shadow-xs'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200/70'
              }`}
            >
              فهرست سمت‌های بلاتصدی ({toPersianDigits(stats.vacantList.length)})
            </button>
            <button
              type="button"
              onClick={() => setRosterTab('waiting')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-colors cursor-pointer ${
                rosterTab === 'waiting'
                  ? 'bg-violet-600 text-white shadow-xs'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200/70'
              }`}
            >
              افراد منتظر سمت ({waitingStats ? toPersianDigits(waitingStats.total) : 'آماده بارگذاری'})
            </button>
            <button
              type="button"
              onClick={() => setRosterTab('special')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-colors cursor-pointer ${
                rosterTab === 'special'
                  ? 'bg-purple-600 text-white shadow-xs'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200/70'
              }`}
            >
              سمت‌های ویژه / سایر ({toPersianDigits(stats.specialList.length)})
            </button>
          </div>

          {(rosterTab !== 'waiting' || waitingStats) && (
            <div className="relative w-full sm:w-64">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                placeholder="جستجوی عنوان، شماره سمت، نام..."
                className="w-full pr-8 pl-3 py-1.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-800 focus:outline-none focus:border-violet-500"
              />
            </div>
          )}
        </div>

        {rosterTab === 'vacant' ? (
          <div className="rounded-xl border border-slate-200 overflow-x-auto max-h-80 overflow-y-auto">
            <table className="w-full text-right text-xs border-collapse font-vazir-fd tabular-nums">
              <thead className="sticky top-0 bg-slate-100 text-[11px] font-bold text-slate-700 border-b border-slate-200">
                <tr>
                  <th className="py-2 px-3">شماره سمت</th>
                  <th className="py-2 px-3">عنوان سمت</th>
                  <th className="py-2 px-3">خانواده شغلی</th>
                  <th className="py-2 px-2.5 text-center">پایه</th>
                  <th className="py-2 px-2.5 text-center">تاریخ بلاتصدی</th>
                  <th className="py-2 px-3">وضعیت درخواست</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredVacantRows.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-6 text-center text-slate-400">
                      موردی یافت نشد.
                    </td>
                  </tr>
                ) : (
                  filteredVacantRows.map(p => (
                    <tr
                      key={p.id}
                      onClick={() => onSelectPosition(p)}
                      className="hover:bg-rose-50/50 cursor-pointer transition-colors"
                    >
                      <td className="py-2 px-3 font-mono text-slate-600 whitespace-nowrap">
                        {toPersianDigits(p.positionNumber)}
                      </td>
                      <td className="py-2 px-3 font-semibold text-slate-800">{p.title}</td>
                      <td className="py-2 px-3 text-slate-600">{p.jobFamilyName || MISSING_DATA_LABEL}</td>
                      <td className="py-2 px-2.5 text-center font-bold text-slate-700">
                        {normalizePositionGrade(p.grade) ? formatPositionGrade(p.grade) : '—'}
                      </td>
                      <td className="py-2 px-2.5 text-center text-slate-600 whitespace-nowrap">
                        {p.vacantDate ? toPersianDigits(p.vacantDate) : '—'}
                      </td>
                      <td className="py-2 px-3 text-slate-700">{p.requestStatus}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        ) : rosterTab === 'waiting' ? (
          !waitingStats ? (
            <div className="rounded-xl border border-dashed border-violet-300 bg-violet-50/40 px-4 py-8 text-center space-y-3">
              <div className="w-10 h-10 rounded-xl bg-violet-100 text-violet-700 flex items-center justify-center mx-auto">
                <Upload className="w-5 h-5" />
              </div>
              <div className="text-xs sm:text-sm font-bold text-slate-800">
                فهرست افراد منتظر سمت هنوز بارگذاری نشده است
              </div>
              <p className="text-[11.5px] text-slate-600 max-w-xl mx-auto leading-relaxed">
                می‌توانید فایل اکسل (.xlsx / .xls / .csv) افراد منتظر سمت را مستقیماً از اینجا بارگذاری کنید یا ابتدا قالب استاندارد اکسل را دانلود نمایید.
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleTriggerUpload}
                  disabled={isUploading}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-xs font-bold transition-colors cursor-pointer"
                >
                  <Upload className="w-4 h-4" />
                  <span>انتخاب و بارگذاری فایل اکسل</span>
                </button>
                <button
                  type="button"
                  onClick={downloadWaitingForPositionTemplate}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-bold transition-colors cursor-pointer"
                >
                  <Download className="w-4 h-4" />
                  <span>دانلود قالب اکسل</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-slate-200 overflow-x-auto max-h-80 overflow-y-auto">
              <table className="w-full text-right text-xs border-collapse font-vazir-fd tabular-nums">
                <thead className="sticky top-0 bg-slate-100 text-[11px] font-bold text-slate-700 border-b border-slate-200">
                  <tr>
                    <th className="py-2 px-3">نام و نام خانوادگی</th>
                    <th className="py-2 px-3">شماره پرسنلی</th>
                    <th className="py-2 px-3">رابطه استخدامی</th>
                    <th className="py-2 px-2.5 text-center">پایه شخصی</th>
                    <th className="py-2 px-3">مدرک تحصیلی</th>
                    <th className="py-2 px-2.5 text-center">سن</th>
                    <th className="py-2 px-2.5 text-center">سابقه</th>
                    <th className="py-2 px-3">شرکت</th>
                    <th className="py-2 px-3">علت انتظار</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredWaitingUploadedRows.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="py-6 text-center text-slate-400">
                        موردی یافت نشد.
                      </td>
                    </tr>
                  ) : (
                    filteredWaitingUploadedRows.map(e => (
                      <tr key={e.id} className="hover:bg-violet-50/40 transition-colors">
                        <td className="py-2 px-3 font-semibold text-slate-800 whitespace-nowrap">
                          {e.fullName || MISSING_DATA_LABEL}
                        </td>
                        <td className="py-2 px-3 font-mono text-slate-600 whitespace-nowrap">
                          {e.personnelCode ? toPersianDigits(e.personnelCode) : '—'}
                        </td>
                        <td className="py-2 px-3 text-slate-700 whitespace-nowrap">
                          {e.employmentType || MISSING_DATA_LABEL}
                        </td>
                        <td className="py-2 px-2.5 text-center font-bold text-amber-800 whitespace-nowrap">
                          {e.personalGrade ? formatPositionGrade(e.personalGrade) : '—'}
                        </td>
                        <td className="py-2 px-3 text-slate-700 whitespace-nowrap">
                          {e.degree || MISSING_DATA_LABEL}
                        </td>
                        <td className="py-2 px-2.5 text-center text-slate-700">
                          {e.age !== undefined ? toPersianDigits(e.age) : '—'}
                        </td>
                        <td className="py-2 px-2.5 text-center text-slate-700">
                          {e.tenureYears !== undefined ? toPersianDigits(e.tenureYears) : '—'}
                        </td>
                        <td className="py-2 px-3 text-slate-600 whitespace-nowrap">
                          {e.company ? COMPANIES[e.company].name : e.companyName || '—'}
                        </td>
                        <td className="py-2 px-3 text-slate-700">{e.waitingReason || '—'}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )
        ) : (
          <div className="rounded-xl border border-slate-200 overflow-x-auto max-h-80 overflow-y-auto">
            <table className="w-full text-right text-xs border-collapse font-vazir-fd tabular-nums">
              <thead className="sticky top-0 bg-slate-100 text-[11px] font-bold text-slate-700 border-b border-slate-200">
                <tr>
                  <th className="py-2 px-3">نام شاغل</th>
                  <th className="py-2 px-3">شماره پرسنلی</th>
                  <th className="py-2 px-3">عنوان سمت</th>
                  <th className="py-2 px-3">خانواده شغلی</th>
                  <th className="py-2 px-3">برچسب وضعیت</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredSpecialRows.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-6 text-center text-slate-400">
                      موردی یافت نشد.
                    </td>
                  </tr>
                ) : (
                  filteredSpecialRows.map(({ position: p, tags }) => (
                    <tr
                      key={p.id}
                      onClick={() => onSelectPosition(p)}
                      className="hover:bg-purple-50/50 cursor-pointer transition-colors"
                    >
                      <td className="py-2 px-3 font-semibold text-slate-800 whitespace-nowrap">
                        {p.occupantName || MISSING_DATA_LABEL}
                      </td>
                      <td className="py-2 px-3 font-mono text-slate-600 whitespace-nowrap">
                        {p.occupantPersonnelCode ? toPersianDigits(p.occupantPersonnelCode) : '—'}
                      </td>
                      <td className="py-2 px-3 text-slate-700">{p.title}</td>
                      <td className="py-2 px-3 text-slate-600">{p.jobFamilyName || MISSING_DATA_LABEL}</td>
                      <td className="py-2 px-3">
                        <div className="flex flex-wrap gap-1">
                          {tags.map(t => (
                            <span
                              key={t}
                              className="px-1.5 py-0.5 rounded bg-purple-50 text-purple-800 border border-purple-200/70 text-[10px] font-semibold whitespace-nowrap"
                            >
                              {t}
                            </span>
                          ))}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}

        {(rosterTab !== 'waiting' || waitingStats) && (
          <div className="flex items-center justify-between text-[11px] text-slate-500 font-vazir-fd">
            <span>
              نمایش{' '}
              {toPersianDigits(
                rosterTab === 'vacant'
                  ? filteredVacantRows.length
                  : rosterTab === 'waiting'
                  ? filteredWaitingUploadedRows.length
                  : filteredSpecialRows.length
              )}{' '}
              مورد از{' '}
              {toPersianDigits(
                rosterTab === 'vacant'
                  ? stats.vacantList.length
                  : rosterTab === 'waiting'
                  ? waitingEntries.length
                  : stats.specialList.length
              )}{' '}
              (حداکثر ۶۰ ردیف در جدول)
            </span>
            {rosterTab !== 'waiting' && (
              <span>برای مشاهده جزئیات کامل سمت، روی ردیف کلیک کنید.</span>
            )}
          </div>
        )}
      </div>
    </>
  );
};
