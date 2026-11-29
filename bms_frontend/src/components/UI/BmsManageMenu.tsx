import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { ChevronDown } from "lucide-react";
import { BmsButton } from "./BmsButton";
import type { BmsEntityAction } from "./BmsEntityCard";

export function BmsManageMenu({ actions, label }: { actions: BmsEntityAction[]; label: string }) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ top: 0, left: 0, maxHeight: 300 });
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const focusLast = useRef(false);
  const menuLabel = `Manage ${label}`;

  useLayoutEffect(() => {
    if (!open) return;

    function place() {
      const rect = trigger.current?.getBoundingClientRect();
      if (!rect) return;
      if (rect.bottom <= 0 || rect.top >= window.innerHeight) {
        setOpen(false);
        return;
      }

      const width = Math.min(288, window.innerWidth - 16);
      const below = window.innerHeight - rect.bottom - 14;
      const above = rect.top - 14;
      const contentHeight = menu.current?.scrollHeight ?? 300;
      const opensBelow = below >= contentHeight || below >= above;
      const maxHeight = Math.max(0, opensBelow ? below : above);
      const height = Math.min(contentHeight, maxHeight);
      setPosition({
        left: Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8)),
        top: opensBelow ? rect.bottom + 6 : Math.max(8, rect.top - height - 6),
        maxHeight,
      });
    }

    place();
    const items = menu.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)");
    if (items?.length) items[focusLast.current ? items.length - 1 : 0].focus();
    else menu.current?.focus();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!menu.current?.contains(target) && !trigger.current?.contains(target)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);

  function closeToTrigger() {
    setOpen(false);
    trigger.current?.focus();
  }

  function onMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape" || event.key === "Tab") {
      if (event.key === "Escape") event.preventDefault();
      closeToTrigger();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();

    const items = Array.from(menu.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []);
    if (!items.length) return;
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    const step = event.key === "ArrowDown" ? 1 : -1;
    const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
      : (index + step + items.length) % items.length;
    items[next].focus();
  }

  return (
    <>
      <BmsButton
        ref={trigger}
        variant="secondary"
        className="min-h-11 shrink-0 focus-visible:outline-2 focus-visible:outline-cyan-300"
        aria-label={menuLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          focusLast.current = false;
          setOpen(value => !value);
        }}
        onKeyDown={event => {
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          event.preventDefault();
          focusLast.current = event.key === "ArrowUp";
          setOpen(true);
        }}
      >
        Manage <ChevronDown className="h-4 w-4" />
      </BmsButton>
      {open && createPortal(
        <div
          ref={menu}
          role="menu"
          aria-label={menuLabel}
          tabIndex={-1}
          style={{ ...position, width: "min(288px, calc(100vw - 1rem))" }}
          className="fixed z-[80] overflow-y-auto overscroll-contain rounded-xl border border-slate-600 bg-slate-900 p-1.5 shadow-2xl"
          onKeyDown={onMenuKeyDown}
        >
          {actions.map((action, index) => (
            <button
              key={index}
              type="button"
              role="menuitem"
              tabIndex={-1}
              disabled={action.disabled}
              className={`flex min-h-11 w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm [overflow-wrap:anywhere] hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-50 ${action.variant === "danger" ? "mt-1 border-t border-rose-400/20 text-rose-200" : "text-slate-100"}`}
              onClick={() => {
                closeToTrigger();
                action.onClick();
              }}
            >
              {action.label}
            </button>
          ))}
        </div>,
        document.body
      )}
    </>
  );
}
