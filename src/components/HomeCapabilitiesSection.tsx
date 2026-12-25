import React, { useMemo } from 'react';
import {
  ArrowLeft,
  ChevronLeft,
  Database,
  ShieldCheck,
  Upload
} from 'lucide-react';
import { ActiveViewMode } from './Header';
import { useApp } from '../context/AppContext';
import { COMPANIES, CompanyCode, Position, RequestStatus } from '../types';
import {
  getAvailableApprovalAction,
  getUserApprovalLevel
} from '../utils/approvalWorkflow';
import { getTodayPersianDate, toPersianDigits } from '../utils/formatters';
import { isActiveRecruitmentRequest } from '../utils/mapPositionsAggregator';
import {
  getSnapshotRecordKind,
  isInternalPlanOnly
} from '../utils/requestPersistence';

interface HomeCapabilitiesSectionProps {
  isDeputy: boolean;
  onSelectView: (view: ActiveViewMode) => void;
}

export const HomeCapabilitiesSection: React.FC<HomeCapabilitiesSectionProps> = ({
  isDeputy,
  onSelectView
}) => {
  const {
    currentUser,
    positions,
    isUsingRealData,
    requestSnapshots,
    uploadSyncReports,
    lastUploadSyncReport,
    setSelectedCompanyTab,
    setSearchQuery,
    setFilterOccupancy,
    setFilterRecruitmentPlan,
    setFilterDegree,
    setFilterAlternativeDegree,
    resetJobClassificationFilters,
    resetHierarchyFilters,
    resetPostTypeFilters,
    setFilterRotational,
    setFilterProvince,
    setFilterRegion,
    setFilterGender,
    setFilterGrade,
    setFilterBlockedStatus,
    setFilterRequestStatus,
    setIsImportModalOpen,
    setRequestModalPosition
  } = useApp();

  const userLevel = getUserApprovalLevel(currentUser);
  const isDirectorGeneral = currentUser.personnelCode === '563255';
  const canSeeInternalPlans = isDeputy || userLevel === 'hr_manager';
  const isCompanyScoped = currentUser.role === 'manager' && Boolean(currentUser.company);
  const scopeLabel = isCompanyScoped && currentUser.company
    ? COMPANIES[currentUser.company].name
    : 'ستاد وزارت نفت و تمامی شرکت‌های اصلی';

  const resetPositionsFilters = () => {
    setSelectedCompanyTab(isCompanyScoped && currentUser.company ? currentUser.company : 'ALL');
    setSearchQuery('');
    setFilterOccupancy('ALL');
    setFilterRecruitmentPlan('ALL');
    setFilterDegree('ALL');
    setFilterAlternativeDegree('ALL');
    resetJobClassificationFilters();
    resetHierarchyFilters();
    resetPostTypeFilters();
    setFilterRotational('ALL');
    setFilterProvince('ALL');
    setFilterRegion('ALL');
    setFilterGender('ALL');
    setFilterGrade('ALL');
    setFilterBlockedStatus('ALL');
    setFilterRequestStatus('ALL');
  };

  const openPositionsWithFilter = (opts?: {
    company?: CompanyCode;
    occupancy?: 'بلاتصدی' | 'دارای شاغل';
    requestStatus?: RequestStatus;
  }) => {
    resetPositionsFilters();
    if (opts?.company) setSelectedCompanyTab(opts.company);
    if (opts?.occupancy) setFilterOccupancy(opts.occupancy);
    if (opts?.requestStatus) setFilterRequestStatus(opts.requestStatus);
    onSelectView('positions');
  };

  const metrics = useMemo(() => {
    const scoped =
      isCompanyScoped && currentUser.company
        ? positions.filter(p => p.company === currentUser.company)
        : positions;

    let occupied = 0;
    let vacant = 0;
    let nearRetirement = 0;
    let activeRequests = 0;
    let completed = 0;
    let rejected = 0;
    let internalPlans = 0;
    let pendingActions = 0;
    const pendingStatusCounts = new Map<RequestStatus, number>();

    let removalPending = 0;
    const pendingList: {
      pos: Position;
      isUrgent: boolean;
      isRemoval: boolean;
    }[] = [];

    const companyMap = new Map<
      CompanyCode,
      {
        code: CompanyCode;
        total: number;
        occupied: number;
        vacant: number;
        activeRequests: number;
        pendingActions: number;
      }
    >();

    const mainOrder: CompanyCode[] = ['NIOC', 'NIGC', 'NIORDC', 'NPC', 'HQ', 'INDEP'];
    for (const code of mainOrder) {
      companyMap.set(code, {
        code,
        total: 0,
        occupied: 0,
        vacant: 0,
        activeRequests: 0,
        pendingActions: 0
      });
    }

    for (const pos of scoped) {
      const bucket = companyMap.get(pos.company);
      if (bucket) {
        bucket.total += 1;
        if (pos.occupancyStatus === 'دارای شاغل') bucket.occupied += 1;
        else if (pos.occupancyStatus === 'بلاتصدی') bucket.vacant += 1;
        if (isActiveRecruitmentRequest(pos)) bucket.activeRequests += 1;
      }

      if (pos.occupancyStatus === 'دارای شاغل') occupied += 1;
      else if (pos.occupancyStatus === 'بلاتصدی') vacant += 1;

      if (pos.isNearRetirement) nearRetirement += 1;
      if (isActiveRecruitmentRequest(pos)) activeRequests += 1;
      if (pos.requestStatus === 'تکمیل جذب') completed += 1;
      if (pos.requestStatus === 'عدم تائید') rejected += 1;

      if (canSeeInternalPlans && isInternalPlanOnly(pos)) {
        internalPlans += 1;
      }

      if (getAvailableApprovalAction(pos, currentUser) !== null) {
        pendingActions += 1;
        if (bucket) bucket.pendingActions += 1;
        pendingStatusCounts.set(
          pos.requestStatus,
          (pendingStatusCounts.get(pos.requestStatus) || 0) + 1
        );
        const isRemoval = pos.requestStatus === 'درخواست حذف از نیاز جذب';
        if (isRemoval) removalPending += 1;
        pendingList.push({
          pos,
          isUrgent: pos.requestPriority === 'فوری',
          isRemoval
        });
      }
    }

    pendingList.sort((a, b) => {
      if (a.isRemoval !== b.isRemoval) return a.isRemoval ? -1 : 1;
      if (a.isUrgent !== b.isUrgent) return a.isUrgent ? -1 : 1;
      return (b.pos.requestDate || '').localeCompare(a.pos.requestDate || '');
    });

    const companySummary = mainOrder
      .map(code => companyMap.get(code)!)
      .filter(row => row.code !== 'INDEP' || row.total > 0);

    // Pick the highest-volume pending status so clicking the inbox card jumps directly to it
    let topPendingStatus: RequestStatus | undefined;
    let topPendingCount = 0;
    for (const [status, count] of pendingStatusCounts.entries()) {
      if (count > topPendingCount) {
        topPendingCount = count;
        topPendingStatus = status;
      }
    }

    const scopedSnapshots = requestSnapshots.filter(snap => {
      if (isCompanyScoped && currentUser.company && snap.company !== currentUser.company) {
        return false;
      }
      if (!canSeeInternalPlans && getSnapshotRecordKind(snap) === 'internal_plan') {
        return false;
      }
      return true;
    });

    const needsReviewArchive = scopedSnapshots.filter(
      s => s.syncState === 'filled_after_request' || s.syncState === 'removed_in_upload'
    ).length;

    const occupancyRate = scoped.length > 0 ? Math.round((occupied / scoped.length) * 100) : 0;

    return {
      total: scoped.length,
      occupied,
      vacant,
      nearRetirement,
      activeRequests,
      completed,
      rejected,
      internalPlans,
      pendingActions,
      topPendingStatus,
      removalPending,
      needsReviewArchive,
      occupancyRate,
      companySummary,
      topPendingItems: pendingList.slice(0, 6)
    };
  }, [positions, currentUser, isCompanyScoped, canSeeInternalPlans, requestSnapshots]);

  const latestSync = lastUploadSyncReport || uploadSyncReports[0] || null;
  const todayFa = useMemo(() => getTodayPersianDate(), []);

  const pendingSubtext =
    metrics.pendingActions > 0
      ? isDeputy && metrics.removalPending > 0
        ? `شامل ${toPersianDigits(metrics.removalPending)} درخواست حذف`
        : 'آماده بررسی و ثبت نظر شما'
      : 'درخواست منتظری ثبت نشده است';

  const activeRequestsSubtext = canSeeInternalPlans
    ? metrics.internalPlans > 0
      ? `${toPersianDigits(metrics.internalPlans)} برنامه درون‌شرکتی`
      : `${toPersianDigits(metrics.completed)} تکمیل جذب`
    : metrics.rejected > 0
    ? `${toPersianDigits(metrics.rejected)} مورد عدم تائید`
    : `${toPersianDigits(metrics.completed)} تکمیل جذب`;

  return (
    <div className="relative z-10 w-full flex-1 flex flex-col justify-between gap-7 p-5 sm:p-8 lg:p-10 text-[#152233]">
      {/* Top Workspace Content */}
      <div className="space-y-6 lg:space-y-7">
        {/* 1. User Identity, Scope & Quick Entry */}
        <section
          aria-label="هویت کاربر و دامنه دسترسی"
          className="flex flex-col xl:flex-row xl:items-end justify-between gap-5 border-b border-[#d5d2c9] pb-6"
        >
          <div className="space-y-2 min-w-0">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11.5px] font-medium text-[#566474]">
              <span className="tabular-nums">{todayFa}</span>
              <span aria-hidden="true" className="text-[#b8b4aa]">·</span>
              <span>{scopeLabel}</span>
              <span aria-hidden="true" className="text-[#b8b4aa]">·</span>
              <span className={isUsingRealData ? 'text-[#1c5e4b] font-semibold' : 'text-[#8c6119] font-semibold'}>
                {isUsingRealData ? 'داده‌های بارگذاری‌شده' : 'داده‌های آزمایشی'}
              </span>
            </div>

            <h2 className="text-xl sm:text-2xl lg:text-[26px] font-bold tracking-tight text-[#142233] leading-snug">
              {isDirectorGeneral
                ? 'نمای کلان وضعیت نیروی انسانی'
                : 'خلاصه وضعیت و کارتابل جذب'}
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => openPositionsWithFilter()}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#1b2e44] hover:bg-[#132233] text-white text-xs sm:text-sm font-bold transition-colors duration-150 cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#b5812e] focus-visible:ring-offset-2 focus-visible:ring-offset-[#f2efe8]"
            >
              <span>ورود به برنامه‌های جذب و تامین</span>
              <ArrowLeft className="w-4 h-4 shrink-0" />
            </button>

            {!isDirectorGeneral && metrics.pendingActions > 0 && (
              <button
                type="button"
                onClick={() =>
                  openPositionsWithFilter(
                    metrics.topPendingStatus
                      ? { requestStatus: metrics.topPendingStatus }
                      : undefined
                  )
                }
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white hover:bg-[#faf6ee] border border-[#c9a363]/70 text-[#7d5414] text-xs sm:text-sm font-semibold transition-colors duration-150 cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#b5812e]"
              >
                <span className="tabular-nums">
                  بررسی {toPersianDigits(metrics.pendingActions)} مورد منتظر اقدام
                </span>
                <ChevronLeft className="w-4 h-4 shrink-0" />
              </button>
            )}
          </div>
        </section>

        {/* 2. Live Actionable KPI & Inbox Strip (Single-Elevation Hairline Grid) */}
        <section aria-label="خلاصه وضعیت کارتابل و شاخص‌های کلیدی">
          <div
            className={`rounded-2xl bg-white border border-[#d8d4cb] shadow-[0_1px_2px_rgba(20,34,51,0.04)] grid grid-cols-1 sm:grid-cols-2 divide-y sm:divide-y-0 sm:divide-x sm:divide-x-reverse divide-[#e6e2da] overflow-hidden ${
              isDirectorGeneral ? 'xl:grid-cols-4' : 'xl:grid-cols-5'
            }`}
          >
            {/* Pending Approvals Inbox — hidden for Director General (macro oversight role) */}
            {!isDirectorGeneral && (
              <button
                type="button"
                onClick={() =>
                  openPositionsWithFilter(
                    metrics.topPendingStatus
                      ? { requestStatus: metrics.topPendingStatus }
                      : undefined
                  )
                }
                className="group p-4 sm:p-5 text-right hover:bg-[#faf8f4] transition-colors duration-150 cursor-pointer flex flex-col justify-between gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#b5812e]"
              >
                <span className="text-[11.5px] font-medium text-[#526070] flex items-center justify-between gap-2">
                  <span>منتظر اقدام و تایید شما</span>
                  <ChevronLeft className="w-3.5 h-3.5 text-[#9aa3ae] group-hover:text-[#9c6a1a] transition-transform duration-150 group-hover:-translate-x-0.5 shrink-0" />
                </span>
                <span
                  className={`text-2xl sm:text-[26px] font-bold tabular-nums leading-none ${
                    metrics.pendingActions > 0 ? 'text-[#9c6a1a]' : 'text-[#142233]'
                  }`}
                >
                  {toPersianDigits(metrics.pendingActions)}
                </span>
                <span className="text-[11px] text-[#667382] truncate">
                  {pendingSubtext}
                </span>
              </button>
            )}

            {/* Total Scoped Positions */}
            <button
              type="button"
              onClick={() => openPositionsWithFilter()}
              className="group p-4 sm:p-5 text-right hover:bg-[#faf8f4] transition-colors duration-150 cursor-pointer flex flex-col justify-between gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#b5812e]"
            >
              <span className="text-[11.5px] font-medium text-[#526070] flex items-center justify-between gap-2">
                <span>سمت‌های مصوب در محدوده</span>
                <ChevronLeft className="w-3.5 h-3.5 text-[#9aa3ae] group-hover:text-[#1b2e44] transition-transform duration-150 group-hover:-translate-x-0.5 shrink-0" />
              </span>
              <span className="text-2xl sm:text-[26px] font-bold tabular-nums text-[#142233] leading-none">
                {toPersianDigits(metrics.total)}
              </span>
              <span className="text-[11px] text-[#667382] tabular-nums truncate">
                {toPersianDigits(metrics.occupancyRate)}٪ تکمیل تصدی ({toPersianDigits(metrics.occupied)} شاغل)
              </span>
            </button>

            {/* Vacant Positions */}
            <button
              type="button"
              onClick={() => openPositionsWithFilter({ occupancy: 'بلاتصدی' })}
              className="group p-4 sm:p-5 text-right hover:bg-[#faf8f4] transition-colors duration-150 cursor-pointer flex flex-col justify-between gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#b5812e]"
            >
              <span className="text-[11.5px] font-medium text-[#526070] flex items-center justify-between gap-2">
                <span>سمت‌های بلاتصدی</span>
                <ChevronLeft className="w-3.5 h-3.5 text-[#9aa3ae] group-hover:text-[#1b2e44] transition-transform duration-150 group-hover:-translate-x-0.5 shrink-0" />
              </span>
              <span className="text-2xl sm:text-[26px] font-bold tabular-nums text-[#142233] leading-none">
                {toPersianDigits(metrics.vacant)}
              </span>
              <span className="text-[11px] text-[#667382] tabular-nums truncate">
                از مجموع {toPersianDigits(metrics.total)} سمت سازمانی
              </span>
            </button>

            {/* Active Recruitment Requests */}
            <button
              type="button"
              onClick={() => openPositionsWithFilter()}
              className="group p-4 sm:p-5 text-right hover:bg-[#faf8f4] transition-colors duration-150 cursor-pointer flex flex-col justify-between gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#b5812e]"
            >
              <span className="text-[11.5px] font-medium text-[#526070] flex items-center justify-between gap-2">
                <span>درخواست‌های فعال جذب</span>
                <ChevronLeft className="w-3.5 h-3.5 text-[#9aa3ae] group-hover:text-[#1b2e44] transition-transform duration-150 group-hover:-translate-x-0.5 shrink-0" />
              </span>
              <span className="text-2xl sm:text-[26px] font-bold tabular-nums text-[#1c4b62] leading-none">
                {toPersianDigits(metrics.activeRequests)}
              </span>
              <span className="text-[11px] text-[#667382] tabular-nums truncate">
                {activeRequestsSubtext}
              </span>
            </button>

            {/* Near Retirement */}
            <button
              type="button"
              onClick={() => onSelectView('analytics')}
              className={`group p-4 sm:p-5 text-right hover:bg-[#faf8f4] transition-colors duration-150 cursor-pointer flex flex-col justify-between gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#b5812e] ${
                isDirectorGeneral ? '' : 'sm:col-span-2 xl:col-span-1'
              }`}
            >
              <span className="text-[11.5px] font-medium text-[#526070] flex items-center justify-between gap-2">
                <span>در آستانه بازنشستگی</span>
                <ChevronLeft className="w-3.5 h-3.5 text-[#9aa3ae] group-hover:text-[#1b2e44] transition-transform duration-150 group-hover:-translate-x-0.5 shrink-0" />
              </span>
              <span className="text-2xl sm:text-[26px] font-bold tabular-nums text-[#142233] leading-none">
                {toPersianDigits(metrics.nearRetirement)}
              </span>
              <span className="text-[11px] text-[#667382] truncate">
                مشاهده تحلیل در داشبورد
              </span>
            </button>
          </div>
        </section>

        {/* 3. Live Executive Workspace Data (replaces duplicate capability photo cards) */}
        <section
          aria-label={
            isDirectorGeneral
              ? 'خلاصه وضعیت شرکت‌های اصلی و ستاد'
              : 'خلاصه وضعیت شرکت‌ها و درخواست‌های منتظر اقدام'
          }
          className={`grid grid-cols-1 gap-4 items-stretch ${
            isDeputy && !isDirectorGeneral ? 'xl:grid-cols-12' : ''
          }`}
        >
          {/* Company Breakdown Table — Deputy & Director General */}
          {isDeputy && (
            <div
              className={`${
                isDirectorGeneral ? '' : 'xl:col-span-7'
              } rounded-2xl bg-white border border-[#d8d4cb] shadow-[0_1px_2px_rgba(20,34,51,0.04)] overflow-hidden flex flex-col`}
            >
              <div className="px-4 sm:px-5 py-3 border-b border-[#e6e2da] flex items-center justify-between gap-3">
                <h3 className="text-xs sm:text-[13px] font-bold text-[#142233]">
                  خلاصه وضعیت شرکت‌های اصلی و ستاد
                </h3>
                <span className="text-[11px] text-[#5e6c7c] hidden sm:inline">
                  برای مشاهده سمت‌های هر شرکت، روی ردیف کلیک کنید
                </span>
              </div>

              <div className="overflow-x-auto flex-1">
                <table className="w-full text-right text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-[#ece8e1] bg-[#f8f6f2] text-[11px] font-semibold text-[#566474]">
                      <th className="py-2.5 px-4 sm:px-5 whitespace-nowrap">شرکت / حوزه</th>
                      <th className="py-2.5 px-3 whitespace-nowrap">سمت مصوب</th>
                      {isDirectorGeneral && (
                        <th className="py-2.5 px-3 whitespace-nowrap">دارای شاغل</th>
                      )}
                      <th className="py-2.5 px-3 whitespace-nowrap">نرخ تصدی</th>
                      <th className="py-2.5 px-3 whitespace-nowrap">بلاتصدی</th>
                      <th className="py-2.5 px-4 sm:px-5 whitespace-nowrap text-left">
                        {isDirectorGeneral ? 'درخواست فعال جذب' : 'منتظر اقدام'}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#efece6]">
                    {metrics.companySummary.map(row => {
                      const rate =
                        row.total > 0 ? Math.round((row.occupied / row.total) * 100) : 0;
                      return (
                        <tr
                          key={row.code}
                          onClick={() => openPositionsWithFilter({ company: row.code })}
                          tabIndex={0}
                          role="button"
                          onKeyDown={e => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              openPositionsWithFilter({ company: row.code });
                            }
                          }}
                          className="hover:bg-[#faf8f4] transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:bg-[#faf6ee]"
                        >
                          <td className="py-3 px-4 sm:px-5 font-semibold text-[#152233] whitespace-nowrap">
                            {COMPANIES[row.code].shortName}
                          </td>
                          <td className="py-3 px-3 text-[#2c3d50] tabular-nums whitespace-nowrap">
                            {toPersianDigits(row.total)}
                          </td>
                          {isDirectorGeneral && (
                            <td className="py-3 px-3 text-[#2c3d50] tabular-nums whitespace-nowrap">
                              {toPersianDigits(row.occupied)}
                            </td>
                          )}
                          <td className="py-3 px-3 whitespace-nowrap">
                            <div className="flex items-center gap-2">
                              <div className="hidden sm:block w-16 h-1.5 rounded-full bg-[#e8e4dc] overflow-hidden shrink-0">
                                <div
                                  className="h-full rounded-full bg-[#1b2e44]"
                                  style={{ width: `${rate}%` }}
                                />
                              </div>
                              <span className="text-[11.5px] text-[#435365] tabular-nums">
                                {toPersianDigits(rate)}٪
                              </span>
                            </div>
                          </td>
                          <td className="py-3 px-3 text-[#435365] tabular-nums whitespace-nowrap">
                            {toPersianDigits(row.vacant)}
                          </td>
                          <td className="py-3 px-4 sm:px-5 tabular-nums whitespace-nowrap text-left">
                            {isDirectorGeneral ? (
                              <span
                                className={
                                  row.activeRequests > 0
                                    ? 'font-semibold text-[#1c4b62]'
                                    : 'text-[#8c96a2]'
                                }
                              >
                                {toPersianDigits(row.activeRequests)}
                              </span>
                            ) : (
                              <span
                                className={
                                  row.pendingActions > 0
                                    ? 'font-bold text-[#9c6a1a]'
                                    : 'text-[#8c96a2]'
                                }
                              >
                                {toPersianDigits(row.pendingActions)}
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Actionable Pending Requests Queue — hidden for Director General (macro oversight role) */}
          {!isDirectorGeneral && (
            <div
              className={`${
                isDeputy ? 'xl:col-span-5' : ''
              } rounded-2xl bg-white border border-[#d8d4cb] shadow-[0_1px_2px_rgba(20,34,51,0.04)] overflow-hidden flex flex-col`}
            >
              <div className="px-4 sm:px-5 py-3 border-b border-[#e6e2da] flex items-center justify-between gap-3">
                <h3 className="text-xs sm:text-[13px] font-bold text-[#142233]">
                  درخواست‌های منتظر اقدام شما
                </h3>
                {metrics.pendingActions > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      openPositionsWithFilter(
                        metrics.topPendingStatus
                          ? { requestStatus: metrics.topPendingStatus }
                          : undefined
                      )
                    }
                    className="text-[11px] font-semibold text-[#1c4b62] hover:text-[#142233] transition-colors cursor-pointer whitespace-nowrap tabular-nums"
                  >
                    مشاهده همه ({toPersianDigits(metrics.pendingActions)})
                  </button>
                )}
              </div>

              {metrics.topPendingItems.length > 0 ? (
                <ul className="divide-y divide-[#efece6] flex-1">
                  {metrics.topPendingItems.map(({ pos, isUrgent, isRemoval }) => (
                    <li
                      key={pos.id}
                      className="px-4 sm:px-5 py-2.5 flex items-center justify-between gap-3 hover:bg-[#faf8f4] transition-colors duration-150"
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="text-xs font-bold text-[#152233] truncate">
                          {pos.title}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-[#5c6a79]">
                          <span>{COMPANIES[pos.company]?.shortName || pos.company}</span>
                          <span aria-hidden="true" className="text-[#c5c0b7]">·</span>
                          <span className="tabular-nums">{toPersianDigits(pos.positionNumber)}</span>
                          <span aria-hidden="true" className="text-[#c5c0b7]">·</span>
                          <span
                            className={
                              isRemoval
                                ? 'text-rose-700 font-semibold'
                                : isUrgent
                                ? 'text-[#9c6a1a] font-semibold'
                                : ''
                            }
                          >
                            {isRemoval ? 'درخواست حذف' : isUrgent ? 'فوری' : pos.requestStatus}
                          </span>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => setRequestModalPosition(pos)}
                        className="shrink-0 px-3 py-1.5 rounded-lg border border-[#c9a363]/70 bg-[#faf6ee] hover:bg-[#f3ebdb] text-[#6f4b10] text-[11.5px] font-semibold transition-colors duration-150 cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#b5812e]"
                      >
                        بررسی
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="flex-1 px-5 py-10 flex flex-col items-center justify-center text-center gap-1.5 text-xs text-[#5e6c7c]">
                  <p className="font-medium text-[#2c3d50]">
                    در حال حاضر درخواستی منتظر اقدام شما نیست.
                  </p>
                  <p className="text-[11px] text-[#73808e]">
                    درخواست‌های ارجاع‌شده به کارتابل شما در این بخش نمایش داده می‌شوند.
                  </p>
                </div>
              )}
            </div>
          )}
        </section>
      </div>

      {/* 4. Data Source Sync Status & Confidentiality Strip */}
      <div className="border-t border-[#d5d2c9] pt-4 flex flex-col xl:flex-row xl:items-center justify-between gap-3 text-[11.5px] text-[#4c5b6c]">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 min-w-0">
          <Database className="w-3.5 h-3.5 text-[#1c4b62] shrink-0" />
          {latestSync ? (
            <>
              <span className="text-[#233447] font-medium">
                آخرین به‌روزرسانی داده: <span className="tabular-nums">{latestSync.timestamp}</span>
              </span>
              {latestSync.fileName && (
                <>
                  <span aria-hidden="true" className="text-[#b8b4aa]">·</span>
                  <span className="text-[#4c5b6c] truncate max-w-[220px]" title={latestSync.fileName}>
                    {latestSync.fileName}
                  </span>
                </>
              )}
              <span aria-hidden="true" className="text-[#b8b4aa]">·</span>
              <span className="tabular-nums">
                {toPersianDigits(latestSync.preservedCount)} درخواست حفظ‌شده
              </span>
            </>
          ) : (
            <span className="text-[#2b3c4e]">
              {isUsingRealData
                ? `منبع داده: اطلاعات بارگذاری‌شده (${toPersianDigits(metrics.total)} سمت فعال)`
                : 'منبع داده: پایگاه آزمایشی داخلی جهت بررسی فرایندها و قابلیت‌ها'}
            </span>
          )}

          {metrics.needsReviewArchive > 0 && (
            <>
              <span aria-hidden="true" className="text-[#b8b4aa]">·</span>
              <button
                type="button"
                onClick={() => openPositionsWithFilter()}
                className="text-[#8c5d12] hover:text-[#6e480d] font-medium underline underline-offset-4 cursor-pointer tabular-nums"
              >
                {toPersianDigits(metrics.needsReviewArchive)} مورد نیازمند بازبینی بایگانی
              </button>
            </>
          )}

          {metrics.rejected > 0 && (
            <>
              <span aria-hidden="true" className="text-[#b8b4aa]">·</span>
              <button
                type="button"
                onClick={() => openPositionsWithFilter({ requestStatus: 'عدم تائید' })}
                className="text-rose-700 hover:text-rose-800 font-medium underline underline-offset-4 cursor-pointer tabular-nums"
              >
                {toPersianDigits(metrics.rejected)} مورد عدم تائید جهت بازنگری
              </button>
            </>
          )}

          {!isUsingRealData && (
            <>
              <span aria-hidden="true" className="text-[#b8b4aa]">·</span>
              <button
                type="button"
                onClick={() => setIsImportModalOpen(true)}
                className="inline-flex items-center gap-1 text-[#1c4b62] hover:text-[#142233] font-semibold cursor-pointer"
              >
                <Upload className="w-3 h-3 shrink-0" />
                <span>بارگذاری فایل اکسل واقعی</span>
              </button>
            </>
          )}
        </div>

        <div className="flex items-start sm:items-center gap-2 text-[11px] text-[#5c6a79] shrink-0">
          <ShieldCheck className="w-3.5 h-3.5 text-[#7c8794] shrink-0 mt-0.5 sm:mt-0" />
          <span>
            محتوای این سامانه محرمانه و ویژه بهره‌برداری مجاز وزارت نفت است؛ ورود کاربران فعلاً بدون رمز عبور فعال است.
          </span>
        </div>
      </div>
    </div>
  );
};
