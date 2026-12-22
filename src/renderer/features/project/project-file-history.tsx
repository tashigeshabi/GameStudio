import { useEffect, useRef, useState } from "react";
import type { CheckpointHistory, ProjectState } from "@/shared/contracts/contracts.js";
import {
  clearCheckpointHistory,
  getCheckpointHistory,
  getFileHistorySettings,
  setFileHistorySettings,
} from "@/renderer/api/api.js";
import { formatBytes } from "@/renderer/utils/format-bytes.js";
import { language, t } from "@/renderer/i18n.js";
import { ChevronLeft, ChevronRight, Clock, Trash2 } from "@/renderer/icons.js";
import {
  Button,
  Dialog,
  Popover,
  SegmentedControl,
  Select,
  Spinner,
} from "@/renderer/ui/index.js";
import { SettingsNote, SettingsRow } from "@/renderer/pages/settings/settings-parts.js";

const DAY = 24 * 60 * 60 * 1000;
type Period = "7" | "30" | "90" | "365" | "Custom";
const PERIODS: readonly Period[] = ["7", "30", "90", "365", "Custom"];

/** 日期输入值需要一段时间，在计算机自己的时区。 */
function localDate(time: number): string {
  const date = new Date(time);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/** 当一个周期开始前的历史开始时，用户选择的日期从当日午夜开始。 */
function startOf(period: Period, date: string): number {
  if (period !== "Custom") return Date.now() - Number(period) * DAY;
  const time = new Date(`${date}T00:00:00`).getTime();
  return Number.isFinite(time) ? time : Number.NaN;
}

function format(time: number, clock: boolean): string {
  return new Intl.DateTimeFormat(
    language,
    clock
      ? { dateStyle: "medium", timeStyle: "short" }
      : { dateStyle: "medium" },
  ).format(time);
}

/**
 * 选择历史清除日期的月份。 `max` 之后的日子无法选择。日期是计算机时区的 `YYYY-MM-DD`。
 */
function DateCalendar({
  value,
  max,
  label,
  onChange,
}: {
  value: string;
  max: string;
  label: string;
  onChange: (date: string) => void;
}) {
  const [year, month] = value.split("-").map(Number) as [number, number];
  const [shown, setShown] = useState({ year, month: month - 1 });
  const first = new Date(shown.year, shown.month, 1);
  // 中文日历以周一为每周第一天，英文日历以周日为第一天。
  const weekStart = language.startsWith("zh") ? 1 : 0;
  const lead = (first.getDay() - weekStart + 7) % 7;
  const days = new Date(shown.year, shown.month + 1, 0).getDate();
  const weekdays = Array.from({ length: 7 }, (_, index) =>
    new Intl.DateTimeFormat(language, { weekday: "narrow" }).format(
      new Date(2024, 0, 7 + weekStart + index),
    ),
  );
  const today = localDate(Date.now());
  const maxMonth = max.slice(0, 7);
  const shownMonth = `${shown.year}-${String(shown.month + 1).padStart(2, "0")}`;
  const move = (step: number) =>
    setShown(({ year, month }) => {
      const next = new Date(year, month + step, 1);
      return { year: next.getFullYear(), month: next.getMonth() };
    });
  return (
    <div
      className="project-file-history-calendar"
      role="group"
      aria-label={label}
    >
      <div className="project-file-history-calendar-header">
        <button
          type="button"
          aria-label={t("projectFileHistory.previousMonth")}
          onClick={() => move(-1)}
        >
          <ChevronLeft size="sm" />
        </button>
        <strong>
          {new Intl.DateTimeFormat(language, {
            year: "numeric",
            month: "long",
          }).format(first)}
        </strong>
        <button
          type="button"
          aria-label={t("projectFileHistory.nextMonth")}
          disabled={shownMonth >= maxMonth}
          onClick={() => move(1)}
        >
          <ChevronRight size="sm" />
        </button>
      </div>
      <div className="project-file-history-calendar-grid">
        {weekdays.map((day, index) => (
          <span
            key={`weekday-${index}`}
            className="project-file-history-calendar-weekday"
            aria-hidden="true"
          >
            {day}
          </span>
        ))}
        {Array.from({ length: lead }, (_, index) => (
          <span key={`lead-${index}`} />
        ))}
        {Array.from({ length: days }, (_, index) => {
          const date = `${shownMonth}-${String(index + 1).padStart(2, "0")}`;
          const classes = [
            date === value ? "is-selected" : "",
            date === today ? "is-today" : "",
          ]
            .filter(Boolean)
            .join(" ");
          return (
            <button
              key={date}
              type="button"
              className={classes}
              aria-pressed={date === value}
              aria-label={format(new Date(`${date}T00:00:00`).getTime(), false)}
              disabled={date > max}
              onClick={() => onChange(date)}
            >
              {index + 1}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** 作为 `formatBytes`，和千兆字节中的：一个项目的文件历史往往需要更多。 */
function size(value: number): string {
  const gigabyte = 1024 * 1024 * 1024;
  return value < gigabyte
    ? formatBytes(value)
    : `${(value / gigabyte).toFixed(1)} GB`;
}

/**
 * 一个项目的文件历史，它允许其翻转，需要多少磁盘，以及释放旧部分的方法。工作区和对话的任何变化都无法改变；它需要的翻转都不能再逆转了。
 */
/** 如何数日清史后载："七日"，"一年"。 */
function periodLabel(days: number): string {
  return t(`projectFileHistory.period${days}` as "projectFileHistory.period7");
}

/**
 * 用于清除每个项目的文件历史的应用设置在几天后。打开或缩短它，首先要问：时间的转折会失去他们的撤消。
 */
export function FileHistoryAutoClear() {
  const [days, setDays] = useState<number>();
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [confirm, setConfirm] = useState<number>();
  useEffect(() => {
    let disposed = false;
    void getFileHistorySettings()
      .then((value) => {
        if (disposed) return;
        setDays(value.autoClearDays);
        setError(value.problem);
      })
      .catch((cause) => {
        if (!disposed) setError(String(cause));
      });
    return () => {
      disposed = true;
    };
  }, []);
  async function save(value: number) {
    setSaving(true);
    try {
      setDays((await setFileHistorySettings(value)).autoClearDays);
      setError(undefined);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
      setConfirm(undefined);
    }
  }
  function choose(value: number) {
    if (value && (!days || value < days)) setConfirm(value);
    else void save(value);
  }
  return (
    <>
      <SettingsRow
        title={t("projectFileHistory.autoClear")}
        description={t("projectFileHistory.autoClearHint")}
      >
        <Select
          size="sm"
          label={t("projectFileHistory.autoClear")}
          value={String(days ?? 0)}
          disabled={days === undefined || saving}
          onChange={(value) => choose(Number(value))}
          options={[
            { value: "0", label: t("projectFileHistory.autoClearOff") },
            ...[7, 30, 90, 365].map((value) => ({
              value: String(value),
              label: periodLabel(value),
            })),
          ]}
        />
      </SettingsRow>
      {error ? <SettingsNote tone="danger">{error}</SettingsNote> : null}
      {confirm ? (
        <Dialog
          open
          size="sm"
          title={t("projectFileHistory.autoClearConfirmTitle", {
            period: periodLabel(confirm),
          })}
          description={t("projectFileHistory.autoClearConfirmDescription")}
          onClose={() => {
            if (!saving) setConfirm(undefined);
          }}
          footer={
            <>
              <Button disabled={saving} onClick={() => setConfirm(undefined)}>
                {t("common.cancel")}
              </Button>
              <Button
                variant="primary"
                disabled={saving}
                onClick={() => void save(confirm)}
              >
                {t("projectFileHistory.autoClearConfirm")}
              </Button>
            </>
          }
        />
      ) : null}
    </>
  );
}

export function ProjectFileHistory({ project }: { project: ProjectState }) {
  // 读取大小时未定义，无法读取时为负。
  const [bytes, setBytes] = useState<number>();
  // 应用在它自己清除历史后过了几天，当它不清除。
  const [autoClearDays, setAutoClearDays] = useState(0);
  const [dialog, setDialog] = useState(false);
  // 明后改，释出一些历史所持：大小再读。
  const [cleared, setCleared] = useState(0);
  useEffect(() => {
    let disposed = false;
    void getCheckpointHistory(project.id)
      .then(({ bytes }) => {
        if (!disposed) setBytes(bytes);
      })
      .catch(() => {
        if (!disposed) setBytes(-1);
      });
    return () => {
      disposed = true;
    };
  }, [project.id, cleared]);
  useEffect(() => {
    let disposed = false;
    void getFileHistorySettings()
      .then(({ autoClearDays }) => {
        if (!disposed) setAutoClearDays(autoClearDays);
      })
      .catch(() => {});
    return () => {
      disposed = true;
    };
  }, []);
  const known = bytes !== undefined && bytes >= 0;
  return (
    <section
      className="project-appearance-row project-file-history"
      aria-label={t("projectFileHistory.title")}
    >
      <div className="project-appearance-copy">
        <strong>{t("projectFileHistory.title")}</strong>
        <span>
          {autoClearDays
            ? t("projectFileHistory.hintAuto", {
                period: periodLabel(autoClearDays),
              })
            : t("projectFileHistory.hint")}
        </span>
      </div>
      <span className="project-file-history-size">
        {bytes === undefined ? (
          <Spinner size={13} />
        ) : known ? (
          t("projectFileHistory.size", { size: size(bytes) })
        ) : (
          t("projectFileHistory.unavailableShort")
        )}
      </span>
      <Button
        size="sm"
        icon={<Trash2 size="sm" />}
        disabled={!known || bytes === 0}
        onClick={() => setDialog(true)}
      >
        {t("projectFileHistory.freeUp")}
      </Button>
      {dialog ? (
        <ClearHistoryDialog
          projectId={project.id}
          onCleared={() => setCleared((count) => count + 1)}
          onClose={() => setDialog(false)}
        />
      ) : null}
    </section>
  );
}

type Preview = { cutoff: number; result?: CheckpointHistory; failed?: boolean };

/**
 * 问于史前。
 * 它说选择的时间可以自由，多少人会失去他们的Undo，它首先读到：按钮在知道之前不关闭，当没有东西可以去掉时不关闭。
 * 它的高度保持不变，无论是选择什么，所以对话框不会移动：数字读完最后一站，暗化，而下一个则读完，并且从一个弹出器中选择一个自定义的日期。
 */
function ClearHistoryDialog({
  projectId,
  onCleared,
  onClose,
}: {
  projectId: string;
  onCleared: () => void;
  onClose: () => void;
}) {
  const today = localDate(Date.now());
  const [period, setPeriod] = useState<Period>("30");
  const [cutoff, setCutoff] = useState(() => startOf("30", ""));
  const [date, setDate] = useState(() => localDate(cutoff));
  const [picking, setPicking] = useState(false);
  const periods = useRef<HTMLDivElement>(null);
  const [preview, setPreview] = useState<Preview>();
  // 数字最后是读的，而新选择的数字是读的。
  const [last, setLast] = useState<CheckpointHistory>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    let disposed = false;
    setPreview({ cutoff });
    void getCheckpointHistory(projectId, cutoff)
      .then((result) => {
        if (disposed) return;
        setPreview({ cutoff, result });
        setLast(result);
      })
      .catch(() => {
        if (!disposed) setPreview({ cutoff, failed: true });
      });
    return () => {
      disposed = true;
    };
  }, [projectId, cutoff]);

  function choose(next: Period): void {
    setError(undefined);
    if (next === "Custom") {
      // 采摘再打开日历。
      setPicking(true);
      if (period !== "Custom") {
        setPeriod("Custom");
        setDate(localDate(cutoff));
        setCutoff(startOf("Custom", localDate(cutoff)));
      }
      return;
    }
    setPeriod(next);
    setCutoff(startOf(next, date));
  }

  // 仅是现在所选时间所读的。
  const shown = preview?.cutoff === cutoff ? preview : undefined;
  const result = shown?.result;
  const figures = result ?? (shown?.failed ? undefined : last);
  const loading = !shown?.failed && !result;
  const removable = result?.removableBytes ?? 0;
  const nothing = result !== undefined && removable === 0;

  async function clear(): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await clearCheckpointHistory(projectId, cutoff);
      onCleared();
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  const close = () => {
    if (!busy) onClose();
  };
  const customLabel =
    period === "Custom"
      ? new Intl.DateTimeFormat(language, {
          month: "short",
          day: "numeric",
        }).format(cutoff)
      : t("projectFileHistory.periodCustom");
  return (
    <Dialog
      open
      size="sm"
      title={t("projectFileHistory.dialogTitle")}
      description={t("projectFileHistory.dialogDescription")}
      onClose={close}
      footer={
        <>
          <Button disabled={busy} onClick={close}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="primary"
            disabled={busy || !result || nothing}
            onClick={() => void clear()}
          >
            {busy
              ? t("projectFileHistory.clearing")
              : nothing
                ? t("projectFileHistory.nothing")
                : result
                  ? t("projectFileHistory.clearSize", { size: size(removable) })
                  : t("projectFileHistory.clear")}
          </Button>
        </>
      }
    >
      <div className="project-file-history-dialog">
        <div className="project-file-history-period" ref={periods}>
          <span className="project-file-history-label">
            {t("projectFileHistory.period")}
          </span>
          <SegmentedControl<Period>
            size="sm"
            label={t("projectFileHistory.period")}
            value={period}
            onChange={choose}
            options={PERIODS.map((value) => ({
              value,
              label:
                value === "Custom"
                  ? customLabel
                  : t(`projectFileHistory.period${value}`),
            }))}
          />
        </div>
        <Popover
          open={picking}
          onClose={() => setPicking(false)}
          anchor={periods}
          placement="bottom-end"
          className="project-file-history-popover"
          label={t("projectFileHistory.customDate")}
        >
          <DateCalendar
            value={date}
            max={today}
            label={t("projectFileHistory.customDate")}
            onChange={(next) => {
              setDate(next);
              setCutoff(startOf("Custom", next));
              setPicking(false);
            }}
          />
        </Popover>
        <div
          className={`project-file-history-summary${loading && figures ? " is-loading" : ""}${nothing ? " is-empty" : ""}`}
          aria-live="polite"
          aria-busy={loading}
        >
          {loading ? (
            <span className="project-file-history-spinner">
              <Spinner size={12} />
            </span>
          ) : null}
          <div className="project-file-history-stats">
            <div className="project-file-history-stat">
              <strong>
                {figures ? size(figures.removableBytes ?? 0) : "—"}
              </strong>
              <span>{t("projectFileHistory.frees")}</span>
            </div>
            <div className="project-file-history-stat">
              <strong>{figures ? (figures.turns ?? 0) : "—"}</strong>
              <span>
                {t("projectFileHistory.turns", { count: figures?.turns ?? 0 })}
              </span>
            </div>
          </div>
          {shown?.failed || error ? (
            <p className="project-file-history-cutoff is-error" role="alert">
              {error ?? t("projectFileHistory.unavailable")}
            </p>
          ) : (
            <p className="project-file-history-cutoff">
              <Clock size="sm" aria-hidden="true" />
              <span>
                {t("projectFileHistory.before", {
                  date: format(cutoff, period !== "Custom"),
                })}
              </span>
            </p>
          )}
        </div>
      </div>
    </Dialog>
  );
}
