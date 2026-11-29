import type { ReactNode } from "react";
import { cn } from "../../lib/cn";
import { BmsCard } from "./BmsCard";
import { BmsButton } from "./BmsButton";
import type { BmsButtonVariant } from "./BmsButton";
import { BmsManageMenu } from "./BmsManageMenu";

type BmsEntityStatus = "active" | "inactive" | "warning" | "danger" | "neutral";

export type BmsEntityAction = {
  label: ReactNode;
  onClick: () => void;
  variant?: BmsButtonVariant;
  disabled?: boolean;
};

type BmsEntityCardProps = {
  eyebrow: string;
  title: ReactNode;
  icon?: ReactNode;
  statusLabel?: string;
  status?: BmsEntityStatus;
  children?: ReactNode;
  meta?: ReactNode;
  helperText?: ReactNode;
  actions?: BmsEntityAction[];
  visibleActionCount?: number;
  primaryActionOnOwnRow?: boolean;
  entityId?: string;
  className?: string;
};

const statusClasses: Record<BmsEntityStatus, string> = {
  active: "border-emerald-300/25 bg-emerald-400/10 text-emerald-100",
  inactive: "border-slate-300/20 bg-slate-400/10 text-slate-200",
  warning: "border-amber-300/25 bg-amber-400/10 text-amber-100",
  danger: "border-rose-300/25 bg-rose-400/10 text-rose-100",
  neutral: "border-cyan-300/20 bg-cyan-400/10 text-cyan-100",
};

export function BmsEntityCard({
  eyebrow,
  title,
  icon,
  statusLabel,
  status = "neutral",
  children,
  meta,
  helperText,
  actions = [],
  visibleActionCount = 1,
  primaryActionOnOwnRow = false,
  entityId,
  className,
}: BmsEntityCardProps) {
  return (
    <BmsCard
        hover
        className={cn(
            "relative flex h-full min-w-0 flex-col overflow-hidden p-4 sm:p-5",
            "border border-cyan-300/20",
            "bg-[linear-gradient(145deg,rgba(20,31,54,0.92),rgba(15,23,42,0.82)_48%,rgba(49,46,129,0.34))]",
            "shadow-[0_24px_70px_rgba(0,0,0,0.38),inset_0_1px_0_rgba(255,255,255,0.05)]",
            "ring-1 ring-white/5",
            className
        )}
        >
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-28 bg-linear-to-t from-cyan-500/10 via-indigo-500/8 to-transparent" />
      <div className="pointer-events-none absolute -right-10 -top-10 h-36 w-36 rounded-full bg-cyan-400/12 blur-3xl" />
      <div className="pointer-events-none absolute -left-10 bottom-0 h-28 w-28 rounded-full bg-indigo-400/10 blur-3xl" />

      <div className="relative flex min-w-0 flex-1 flex-col">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            {icon && (
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border border-cyan-300/15 bg-slate-900/55 text-cyan-200 shadow-lg shadow-cyan-950/20">
                {icon}
              </div>
            )}

            <div className="min-w-0">
              <p className="text-xs font-semibold uppercase tracking-[0.24em] text-cyan-300/75">
                {eyebrow}
              </p>

              <h3 className="mt-1 text-lg font-semibold leading-6 tracking-tight text-slate-100 [overflow-wrap:anywhere]">
                {title}
              </h3>
            </div>
          </div>

          {statusLabel && (
            <span
              className={cn(
                "shrink-0 rounded-full border px-3 py-1 text-xs font-bold",
                statusClasses[status]
              )}
            >
              {statusLabel}
            </span>
          )}
        </div>

        {meta && (
          <div className="mt-4 text-sm leading-6 text-slate-300 [overflow-wrap:anywhere]">
            {meta}
          </div>
        )}

        {helperText && (
          <div className="mt-4 flex items-center gap-2 text-xs text-slate-400">
            <span className="text-violet-300">✣</span>
            <span>{helperText}</span>
          </div>
        )}

        {children && <div className="mt-4">{children}</div>}

        {entityId && <details className="mt-3 text-xs text-slate-400">
          <summary className="w-fit cursor-pointer rounded focus-visible:outline-2 focus-visible:outline-cyan-300">{eyebrow} ID</summary>
          <p className="mt-2 select-all break-all text-slate-300">{entityId}</p>
        </details>}

        {actions.length > 0 && (
          <div className="mt-auto flex flex-wrap items-stretch gap-2 pt-5">
            {actions.slice(0, visibleActionCount).map((action, index) => (
              <BmsButton
                key={index}
                variant={action.variant ?? "secondary"}
                size="md"
                onClick={action.onClick}
                disabled={action.disabled}
                className={cn(
                  "min-h-11 min-w-0 whitespace-normal [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-cyan-300",
                  primaryActionOnOwnRow && index === 0 ? "basis-full" : "flex-[1_1_7rem]"
                )}
              >
                {action.label}
              </BmsButton>
            ))}
            {actions.length > visibleActionCount && <BmsManageMenu actions={actions.slice(visibleActionCount)} label={typeof title === "string" ? title : eyebrow} />}
          </div>
        )}
      </div>
    </BmsCard>
  );
}
